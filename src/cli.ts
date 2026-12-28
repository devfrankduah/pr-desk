import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ask } from "./desk/ask.ts";
import type { Desk } from "./desk/desk.ts";
import { findDuplicates } from "./desk/duplicates.ts";
import { NothingSavedError, UsageError } from "./desk/errors.ts";
import { explainFailure } from "./desk/failures.ts";
import { Ledger, defaultBudget } from "./desk/ledger.ts";
import { writeMessage } from "./desk/message.ts";
import { chooseModel, defaultLimits, providers } from "./desk/models.ts";
import { askPanel } from "./desk/panel.ts";
import { explainPlan, planMerges } from "./desk/plan.ts";
import { defaultRepo } from "./desk/project.ts";
import { findPullRequest, loadLiveQueue, loadSavedQueue } from "./desk/queue.ts";
import type { LoadedQueue } from "./desk/queue.ts";
import { loadScreenshot, readScreenshot } from "./desk/screenshot.ts";
import {
  conversationSoFar,
  defaultDataFolder,
  filesFor,
  forgetConversation,
  loadSession,
  mergeByNumber,
  readWork,
  refreshSession,
  rememberAnswer,
  saveQueue,
  saveSession,
  savedAnswer,
  updateWork,
} from "./desk/session.ts";
import type { Session } from "./desk/session.ts";
import { createReviewer } from "./desk/triage.ts";
import {
  answerView,
  costView,
  duplicatesView,
  failureView,
  panelView,
  planView,
  preparationView,
  printable,
  queueView,
  triageView,
} from "./desk/view.ts";

const help = `PR desk: triage the open pull requests of a GitHub repository

Usage: npm run desk -- <command> [options]

Commands
  queue               List the open pull requests
  review              Triage pull requests that have no saved review yet
  review <number>     Review one in depth: risk, facts, checks to run, a script
  duplicates          Find pull requests that do the same job
  ask "<question>"    Ask about the queue, for example "what breaks if I merge #1045?"
  plan                Decide a merge order and explain it
  message             Draft a status message from the plan

Options
  --offline           Answer from saved results. Makes no calls and costs nothing
  --live              Read the queue from GitHub with the gh CLI, not the example copy
  --repo <owner/name> Repository for --live and --offline (default ${defaultRepo})
  --queue <file>      Use another saved queue
  --model <choice>    ${providers.join(", ")}, or provider/model
  --tokens <count>    Longest reply to accept (default ${defaultLimits.maxTokens})
  --budget <dollars>  Stop before spending more than this (default ${defaultBudget.usd})
  --limit <count>     Most pull requests to triage in one run (default 8)
  --panel             With review <number>: ask several providers to vote
  --screenshot <file> With review <number>: read a screenshot from the PR
  --to <name>         With message: who it is for (default "the maintainers")
  --new               With ask: forget the earlier questions
  --help              Show this

Exit codes: 0 done, 1 failed, 2 wrong usage, 3 nothing saved, 4 budget reached`;

export type Io = {
  print(text: string): void;
  printError(text: string): void;
  dataFolder: string;
  today(): string;
};

const exit = { done: 0, failed: 1, usage: 2, nothingSaved: 3, budget: 4 } as const;

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        offline: { type: "boolean", default: false },
        live: { type: "boolean", default: false },
        repo: { type: "string", default: defaultRepo },
        queue: { type: "string" },
        model: { type: "string", default: "openai" },
        tokens: { type: "string", default: String(defaultLimits.maxTokens) },
        budget: { type: "string", default: String(defaultBudget.usd) },
        limit: { type: "string", default: "8" },
        panel: { type: "boolean", default: false },
        screenshot: { type: "string" },
        to: { type: "string", default: "the maintainers" },
        new: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (cause) {
    throw new UsageError(cause instanceof Error ? cause.message : String(cause), {
      cause,
    });
  }
}

function positive(value: string, name: string): number {
  const number = Number(value);
  if (value.trim() === "" || !Number.isFinite(number) || number <= 0) {
    throw new UsageError(`--${name} should be a number above 0, not "${value}"`);
  }
  return number;
}

function wholeNumber(value: string, name: string): number {
  const number = positive(value, name);
  if (!Number.isInteger(number)) {
    throw new UsageError(`--${name} should be a whole number, not "${value}"`);
  }
  return number;
}

function pullRequestNumber(value: string): number {
  const digits = /^#?(\d+)$/.exec(value)?.[1];
  if (!digits) throw new UsageError(`"${value}" is not a pull request number`);
  return Number(digits);
}

type Context = {
  desk: Desk;
  session: Session;
  io: Io;
  offline: boolean;
  options: ReturnType<typeof parse>["values"];
};

const nothingSaved = (what: string) =>
  new NothingSavedError(`No saved ${what}`);

async function reviewOne({ desk, session, io, offline, options }: Context, number: number) {
  const pullRequest = findPullRequest(desk.queue, number);
  const work = readWork(session);
  if (offline) {
    const review = work.reviews.find((item) => item.number === number);
    if (!review) throw nothingSaved(`review of #${number}`);
    io.print(triageView(pullRequest.title, review));
    const preparation = work.preparations.find((item) => item.number === number);
    if (preparation) io.print(preparationView(preparation));
    return;
  }
  // Read before anything is paid for, so a wrong path costs nothing.
  const screenshot = options.screenshot
    ? await loadScreenshot(options.screenshot)
    : null;
  const reviewer = createReviewer(desk);
  const { review, preparation } = await reviewer.withProgress(
    pullRequest,
    ({ step, status }) => io.printError(`${step}: ${status}`),
    async () => ({
      review: await reviewer.triage(pullRequest),
      preparation: await reviewer.prepare(pullRequest),
    }),
  );
  updateWork(session, {
    reviews: mergeByNumber(work.reviews, [review]),
    preparations: mergeByNumber(work.preparations, [
      { ...preparation, number, updatedAt: pullRequest.updatedAt },
    ]),
  });
  io.print(triageView(pullRequest.title, review));
  io.print(preparationView(preparation));
  if (screenshot) {
    const seen = await readScreenshot(desk, pullRequest, screenshot);
    io.print(
      printable(
        `Screenshot: ${seen.shows}${seen.looksBroken ? " (shows a failure)" : ""}\n  ${seen.text}`,
      ),
    );
  }
  if (options.panel) {
    const members = ["openai", "anthropic", "google", "xai", "deepseek"].map(
      (provider) =>
        chooseModel(provider, { maxTokens: desk.model.maxTokens }),
    );
    io.print(panelView(await askPanel(desk, members, pullRequest)));
  }
}

async function reviewQueue({ desk, session, io, offline, options }: Context) {
  const { pullRequests } = desk.queue;
  const work = readWork(session);
  const titleOf = (number: number) =>
    pullRequests.find((item) => item.number === number)?.title ?? "";
  if (offline) {
    if (work.reviews.length === 0) throw nothingSaved("reviews");
    for (const review of work.reviews) {
      io.print(triageView(titleOf(review.number), review));
    }
    return;
  }
  const done = new Set(work.reviews.map(({ number }) => number));
  const waiting = pullRequests.filter(({ number }) => !done.has(number));
  const chosen = waiting.slice(0, wholeNumber(options.limit, "limit"));
  const { reviews, failures } = await createReviewer(desk).triageAll(
    chosen,
    ({ step, errorCode }) =>
      io.printError(`The ${step} step failed (${errorCode ?? "no code"})`),
  );
  updateWork(session, { reviews: mergeByNumber(work.reviews, reviews) });
  for (const review of reviews) {
    io.print(triageView(titleOf(review.number), review));
  }
  const left = waiting.length - chosen.length;
  if (left > 0) io.print(`${left} more to review. Run it again to continue.`);
  const first = failures[0];
  if (first) {
    io.printError(`Failed: ${failures.map(({ number }) => `#${number}`).join(", ")}`);
    throw first.error;
  }
  if (chosen.length === 0) io.print("Every pull request has a saved review");
}

async function duplicates({ desk, session, io, offline }: Context) {
  if (offline) {
    const saved = readWork(session).duplicates;
    if (!saved) throw nothingSaved("duplicate check");
    io.print(duplicatesView(saved));
    return;
  }
  const { duplicates: found, skipped } = await findDuplicates(desk);
  updateWork(session, { duplicates: found });
  io.print(duplicatesView(found));
  if (skipped > 0) io.print(`${skipped} less similar pairs were not checked`);
}

async function answer({ desk, session, io, offline, options }: Context, question: string) {
  if (offline) {
    const saved = savedAnswer(session, question);
    if (saved === null) throw nothingSaved("answer to that question");
    io.print(printable(saved));
    return;
  }
  if (options.new) forgetConversation(session);
  const reply = await ask(desk, question, { earlier: conversationSoFar(session) });
  rememberAnswer(session, question, reply.text);
  io.print(answerView(reply));
}

async function plan({ desk, session, io, offline }: Context) {
  const work = readWork(session);
  if (offline) {
    if (!work.plan) throw nothingSaved("plan");
    io.print(planView(work.plan.steps));
    if (work.plan.explanation) io.print(printable(work.plan.explanation));
    return;
  }
  const { steps } = await planMerges(desk, {
    pullRequests: desk.queue.pullRequests,
    risks: work.reviews.map(({ number, risk, breaking }) => ({ number, risk, breaking })),
    duplicates: (work.duplicates ?? []).map(({ left, right, keep }) => ({ left, right, keep })),
  });
  // Printed and saved first: the order stands even if the explanation fails.
  io.print(planView(steps));
  updateWork(session, { plan: { steps, explanation: "" } });
  const explanation = await explainPlan(desk, steps);
  updateWork(session, { plan: { steps, explanation } });
  io.print(printable(explanation));
}

async function message({ desk, session, io, offline, options }: Context) {
  const work = readWork(session);
  if (offline) {
    if (work.message === null) throw nothingSaved("message");
    io.print(printable(work.message));
    return;
  }
  if (!work.plan) {
    throw new NothingSavedError("There is no plan to write about yet");
  }
  const { text, wording } = await writeMessage(desk, work.plan.steps, options.to);
  updateWork(session, { message: text });
  io.print(printable(text));
  if (wording === "standard") {
    io.printError("The model's draft was not usable, so this is the standard wording");
  }
}

async function dispatch(
  command: string,
  rest: string[],
  context: Context,
): Promise<void> {
  const { desk, session, io } = context;
  const [first, ...extra] = rest;
  if (extra.length > 0) {
    throw new UsageError(`Unexpected "${extra.join(" ")}". Quote the question to ask it as one.`);
  }
  if (first !== undefined && command !== "review" && command !== "ask") {
    throw new UsageError(`"${command}" takes no arguments`);
  }
  switch (command) {
    case "queue":
      io.print(queueView(desk.queue, readWork(session).reviews));
      return;
    case "review":
      return first === undefined
        ? reviewQueue(context)
        : reviewOne(context, pullRequestNumber(first));
    case "duplicates":
      return duplicates(context);
    case "ask":
      if (!first?.trim()) throw new UsageError(`ask needs a question in quotes`);
      return answer(context, first);
    case "plan":
      return plan(context);
    case "message":
      return message(context);
    default:
      throw new UsageError(`There is no "${command}" command`);
  }
}

function exitCodeFor(code: string): number {
  if (code === "desk.nothing_saved") return exit.nothingSaved;
  if (code === "desk.budget_reached") return exit.budget;
  if (code === "desk.model_choice") return exit.usage;
  return exit.failed;
}

function openQueue(options: Context["options"], io: Io): Promise<LoadedQueue> {
  const { live, offline, repo, queue: file } = options;
  if (live) return loadLiveQueue(repo, io.today());
  if (file !== undefined) return loadSavedQueue(file);
  const kept = filesFor(repo, io.dataFolder).queue;
  if (offline && existsSync(kept)) return loadSavedQueue(kept);
  if (repo === defaultRepo) return loadSavedQueue();
  throw offline
    ? nothingSaved(`queue for ${repo}`)
    : new UsageError(`Add --live to read ${repo} from GitHub`);
}

export async function main(args: string[], io: Io): Promise<number> {
  let ledger: Ledger | undefined;
  try {
    const { values: options, positionals } = parse(args);
    const [command, ...rest] = positionals;
    if (options.help || command === undefined) {
      io.print(help);
      return options.help ? exit.done : exit.usage;
    }
    if (options.offline && options.live) {
      throw new UsageError("--offline and --live can't be used together");
    }
    const loaded = await openQueue(options, io);
    const files = filesFor(loaded.queue.repo, io.dataFolder);
    ledger = new Ledger(randomUUID().slice(0, 8), {
      ...defaultBudget,
      usd: positive(options.budget, "budget"),
    });
    const limits = { maxTokens: wholeNumber(options.tokens, "tokens") };
    const desk: Desk = {
      ...loaded,
      model: chooseModel(options.model, limits),
      ledger,
    };
    if (loaded.queue.partial) {
      io.printError(`Only the newest ${loaded.queue.pullRequests.length} open pull requests were read`);
    }
    const session = await loadSession(loaded.queue, files.session);
    if (session.stale && !options.offline) refreshSession(session, loaded.queue);
    if (session.stale) {
      io.printError("Saved results are from an older queue");
    }
    try {
      await dispatch(command, rest, {
        desk,
        session,
        io,
        offline: options.offline,
        options,
      });
    } finally {
      // Whatever was paid for is kept, even when a later step failed. A plan
      // is worth keeping before anything was paid for.
      const changed =
        ledger.report().totals.calls > 0 || options.new || command === "plan";
      if (!options.offline) {
        if (changed) await saveSession(session, files.session);
        if (changed || options.live) await saveQueue(loaded.queue, files.queue);
      }
    }
    return exit.done;
  } catch (error) {
    if (error instanceof UsageError) {
      io.printError(`${error.message}\nRun with --help to see every command`);
      return exit.usage;
    }
    const failure = explainFailure(error);
    io.printError(failureView(failure));
    return exitCodeFor(failure.code);
  } finally {
    const report = ledger?.report();
    if (report && report.totals.calls > 0) io.printError(costView(report));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), {
    print: (text) => console.log(text),
    printError: (text) => console.error(text),
    dataFolder: defaultDataFolder,
    today: () => new Date().toISOString().slice(0, 10),
  });
}
