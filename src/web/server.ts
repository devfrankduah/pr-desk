import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ask } from "../desk/ask.ts";
import type { Desk } from "../desk/desk.ts";
import { UsageError } from "../desk/errors.ts";
import { explainFailure } from "../desk/failures.ts";
import { Ledger } from "../desk/ledger.ts";
import { chooseModel } from "../desk/models.ts";
import { planMerges } from "../desk/plan.ts";
import { defaultRepo } from "../desk/project.ts";
import { findPullRequest, loadLiveQueue, loadSavedQueue } from "../desk/queue.ts";
import type { LoadedQueue } from "../desk/queue.ts";
import {
  conversationSoFar,
  filesFor,
  loadSession,
  mergeByNumber,
  readWork,
  refreshSession,
  rememberAnswer,
  saveQueue,
  saveSession,
  updateWork,
} from "../desk/session.ts";
import type { Session } from "../desk/session.ts";
import { createReviewer } from "../desk/triage.ts";
import type { Preparation, Triage } from "../desk/triage.ts";
import { failureView } from "../desk/view.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export type WebOptions = {
  loaded?: LoadedQueue;
  dataFolder?: string;
  reportsFolder?: string;
  model?: string;
};

const pages: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/style.css": ["style.css", "text/css"],
};

const securityHeaders = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Any website the maintainer has open can send requests to localhost, and a
 * review costs money. The Host check stops DNS rebinding, and requiring JSON
 * plus our own origin stops cross-site posts.
 */
function assertLocal(request: IncomingMessage): void {
  const host = request.headers.host ?? "";
  if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) {
    throw new RequestError(403, "PR desk only answers on localhost");
  }
  if (request.method !== "POST") return;
  if (request.headers.origin !== `http://${host}`) {
    throw new RequestError(403, "Requests from other sites are refused");
  }
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new RequestError(415, "Send JSON");
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > 10_000) throw new RequestError(413, "That is too long");
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new RequestError(400, "That is not valid JSON");
  }
  if (typeof value !== "object" || value === null) {
    throw new RequestError(400, "Send a JSON object");
  }
  return value as Record<string, unknown>;
}

type GateSummary = { verdict: string; problem: string | null };

async function readGates(folder: string): Promise<Map<number, GateSummary>> {
  const gates = new Map<number, GateSummary>();
  if (!existsSync(folder)) return gates;
  for (const file of await readdir(folder)) {
    const number = Number(/^gate-(\d+)\.json$/.exec(file)?.[1]);
    if (!number) continue;
    const report = JSON.parse(await readFile(join(folder, file), "utf8")) as {
      verdict: string;
      stages: { title: string; checks: { name: string; status: string }[] }[];
    };
    const stage = report.stages.find(({ checks }) => checks.some(({ status }) => status === "fail"));
    const check = stage?.checks.find(({ status }) => status === "fail");
    gates.set(number, {
      verdict: report.verdict,
      problem: stage && check ? `${stage.title}: ${check.name}` : null,
    });
  }
  return gates;
}

const reviewForPage = (review: Triage, preparation?: Preparation) => ({
  summary: review.summary,
  risk: review.risk,
  breaking: review.breaking,
  reasons: review.reasons,
  toTest: preparation?.checkByHand ?? [],
});

export function createDeskServer(options: WebOptions = {}): Server {
  const reportsFolder = options.reportsFolder ?? here("../../reports");
  const loading = options.loaded ? Promise.resolve(options.loaded) : loadSavedQueue();
  // One change at a time, or two reviews finishing together would each save
  // the session without the other.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <Value>(work: () => Promise<Value>): Promise<Value> => {
    const result = turn.then(work);
    turn = result.catch(() => {});
    return result;
  };
  const openDesk = async (): Promise<Desk> => ({
    ...(await loading),
    model: chooseModel(options.model ?? "openai"),
    ledger: new Ledger(randomUUID()),
  });

  /** Reviews of pull requests that changed since are dropped, not shown. */
  const openSession = async () => {
    const { queue } = await loading;
    const session = await loadSession(queue, filesFor(queue.repo, options.dataFolder).session);
    if (session.stale) refreshSession(session, queue);
    return session;
  };

  /** The queue goes with it, for the desk's --offline. */
  const keepSession = async (session: Session) => {
    const { queue } = await loading;
    const files = filesFor(queue.repo, options.dataFolder);
    await saveSession(session, files.session);
    await saveQueue(queue, files.queue);
  };

  async function queuePage() {
    const { queue } = await loading;
    const work = readWork(await openSession());
    // The gate only builds llm-exe. Its reports are named by number, and another
    // repository can have a pull request with the same one.
    const gated = queue.repo === defaultRepo;
    const gates = gated ? await readGates(reportsFolder) : null;
    const { steps } = await planMerges(
      { ledger: new Ledger(randomUUID()) },
      { pullRequests: queue.pullRequests, risks: work.reviews, duplicates: work.duplicates ?? [] },
    );
    return {
      repo: queue.repo,
      takenAt: queue.takenAt,
      partial: queue.partial,
      hasReport: gated && existsSync(join(reportsFolder, "report.html")),
      pulls: steps.map((step) => {
        const { number, title, author, draft, fork, files, additions, deletions } =
          findPullRequest(queue, step.number);
        const review = work.reviews.find((item) => item.number === number);
        // Null means the gate hasn't run, and undefined that there is no gate.
        const gate = gates ? (gates.get(number) ?? null) : undefined;
        const blocked = gate ? gate.verdict !== "safe" : false;
        return {
          number, title, author, draft, fork, files, additions, deletions, gate,
          place: step.verdict === "merge" && !blocked ? "ready" : "hold",
          reasons: blocked ? ["the gate blocks it", ...step.reasons] : step.reasons,
          savedReview: review
            ? reviewForPage(review, work.preparations.find((item) => item.number === number))
            : null,
        };
      }),
    };
  }

  async function review(number: number) {
    const desk = await openDesk();
    const pullRequest = desk.queue.pullRequests.find((item) => item.number === number);
    if (!pullRequest) throw new RequestError(404, `#${number} is not in the queue`);
    const reviewer = createReviewer(desk);
    const [triage, preparation] = await Promise.all([
      reviewer.triage(pullRequest),
      reviewer.prepare(pullRequest),
    ]);
    await inTurn(async () => {
      const session = await openSession();
      const work = readWork(session);
      updateWork(session, {
        reviews: mergeByNumber(work.reviews, [triage]),
        preparations: mergeByNumber(work.preparations, [
          { ...preparation, number, updatedAt: pullRequest.updatedAt },
        ]),
      });
      await keepSession(session);
    });
    return reviewForPage(triage, preparation);
  }

  async function answer(question: unknown) {
    if (typeof question !== "string" || question.trim() === "" || question.length > 500) {
      throw new RequestError(400, "Ask a question of up to 500 characters");
    }
    const desk = await openDesk();
    const before = await openSession();
    const reply = await ask(desk, question, { earlier: conversationSoFar(before) });
    await inTurn(async () => {
      const session = await openSession();
      rememberAnswer(session, question, reply.text);
      await keepSession(session);
    });
    return {
      answer: reply.text,
      steps: reply.lookups.map(({ tool }) => tool.replaceAll("_", " ")),
    };
  }

  async function route(request: IncomingMessage, response: ServerResponse) {
    assertLocal(request);
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const json = (value: unknown) => {
      response.writeHead(200, { ...securityHeaders, "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.method === "GET") {
      const page = pages[pathname];
      if (page) {
        const [file, type] = page;
        const body = await readFile(here(`./public/${file}`));
        response.writeHead(200, { ...securityHeaders, "content-type": `${type}; charset=utf-8` });
        response.end(body);
        return;
      }
      if (pathname === "/api/queue") return json(await queuePage());
      if (pathname === "/report" && existsSync(join(reportsFolder, "report.html"))) {
        response.writeHead(200, {
          ...securityHeaders,
          // The report is one self-contained file, so its styles are inline.
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
          "content-type": "text/html; charset=utf-8",
        });
        response.end(await readFile(join(reportsFolder, "report.html")));
        return;
      }
    }
    if (request.method === "POST") {
      const body = await readJson(request);
      const number = /^\/api\/pulls\/(\d{1,7})\/review$/.exec(pathname)?.[1];
      if (number) return json(await review(Number(number)));
      if (pathname === "/api/ask") return json(await answer(body.question));
    }
    throw new RequestError(404, "Nothing here");
  }

  return createServer((request, response) => {
    route(request, response).catch((error: unknown) => {
      const status = error instanceof RequestError ? error.status : 502;
      const failure = explainFailure(error);
      const message = error instanceof RequestError ? error.message : `${failure.summary} ${failure.advice}`.trim();
      if (!response.headersSent) {
        response.writeHead(status, { ...securityHeaders, "content-type": "application/json" });
      }
      response.end(JSON.stringify({ error: message }));
    });
  });
}

const usage = `Usage: npm run web -- [options]

  --live              Read the queue from GitHub with the gh CLI, not the example copy
  --repo <owner/name> Repository for --live (default ${defaultRepo})
  --help              Show this

It answers on port 4170, or on the one in PORT.`;

function readOptions() {
  try {
    return parseArgs({
      options: {
        live: { type: "boolean", default: false },
        repo: { type: "string", default: defaultRepo },
        help: { type: "boolean", short: "h", default: false },
      },
    }).values;
  } catch (cause) {
    throw new UsageError(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

async function start(): Promise<void> {
  const { live, repo, help } = readOptions();
  if (help) return console.log(usage);
  if (!live && repo !== defaultRepo) {
    throw new UsageError(`Add --live to read ${repo} from GitHub`);
  }
  const loaded = live
    ? await loadLiveQueue(repo, new Date().toISOString().slice(0, 10))
    : await loadSavedQueue();
  const port = Number(process.env.PORT ?? 4170);
  createDeskServer({ loaded }).listen(port, "127.0.0.1", () => {
    console.log(`PR desk is at http://localhost:${port}, showing ${loaded.queue.repo}`);
  });
}

if (import.meta.main) {
  try {
    await start();
  } catch (error) {
    const wrongUsage = error instanceof UsageError;
    console.error(wrongUsage ? `${error.message}\n\n${usage}` : failureView(explainFailure(error)));
    process.exitCode = wrongUsage ? 2 : 1;
  }
}
