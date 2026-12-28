import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createDeskServer } from "../../src/web/server.ts";
import { matchesSnapshot } from "../../testing/snapshot.ts";
import { cassette, scripted } from "../../testing/wire.ts";
import { onWire, pullRequest, queueOf, realQueue } from "./support.ts";

type Reply = { status: number; headers: Record<string, unknown>; body: string };
type Send = { method?: string; headers?: Record<string, string>; body?: string };

/** Talks to the server over an in-memory socket, since the gate has no network. */
function send(server: Server, path: string, { method = "GET", headers = {}, body }: Send = {}) {
  const [client, remote] = duplexPair();
  server.emit("connection", remote);
  return new Promise<Reply>((resolve, reject) => {
    const outgoing = request(
      { path, method, headers: { host: "localhost:4170", connection: "close", ...headers }, createConnection: () => client },
      (incoming) => {
        let text = "";
        incoming.on("data", (chunk) => (text += String(chunk)));
        incoming.on("end", () => resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers, body: text }));
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

const fromPage = { origin: "http://localhost:4170", "content-type": "application/json" };

async function withServer(numbers: number[], work: (server: Server) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "pr-desk-web-"));
  try {
    await work(
      createDeskServer({
        loaded: await realQueue(numbers),
        dataFolder: join(folder, "data"),
        reportsFolder: join(folder, "reports"),
      }),
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("reviews a pull request and answers a question from the page", () =>
  onWire(cassette("desk/web"), () =>
    withServer([1038, 1062], async (server) => {
      const before = JSON.parse((await send(server, "/api/queue")).body);
      const review = await send(server, "/api/pulls/1038/review", { method: "POST", headers: fromPage, body: "{}" });
      const reply = await send(server, "/api/ask", {
        method: "POST",
        headers: fromPage,
        body: JSON.stringify({ question: "Which pull request changes the number parser?" }),
      });
      const after = JSON.parse((await send(server, "/api/queue")).body);
      assert.equal(review.status, 200, review.body);
      assert.equal(reply.status, 200, reply.body);
      const saved = after.pulls.find((pull: { number: number }) => pull.number === 1038).savedReview;
      assert.deepEqual(saved, JSON.parse(review.body));
      matchesSnapshot("desk/web", { before, review: JSON.parse(review.body), reply: JSON.parse(reply.body) });
    }),
  ));

test("shows gate results for llm-exe only, since another repository can use the same numbers", async () => {
  const folder = await mkdtemp(join(tmpdir(), "pr-desk-web-"));
  try {
    const reportsFolder = join(folder, "reports");
    await mkdir(reportsFolder);
    await writeFile(join(reportsFolder, "report.html"), "<p>");
    await writeFile(
      join(reportsFolder, "gate-7.json"),
      JSON.stringify({ verdict: "blocked", stages: [{ title: "Types", checks: [{ name: "tsc", status: "fail" }] }] }),
    );
    const { queue, diffs } = queueOf([pullRequest(), pullRequest({ number: 8 })]);
    const pageFor = async (repo: string) => {
      const loaded = { queue: { ...queue, repo }, diffs };
      const server = createDeskServer({ loaded, reportsFolder, dataFolder: join(folder, "data") });
      const { hasReport, pulls } = JSON.parse((await send(server, "/api/queue")).body);
      return {
        hasReport,
        pulls: pulls.map(({ number, gate, place }: Record<string, unknown>) => ({ number, gate, place })),
      };
    };
    assert.deepEqual(await pageFor("llm-exe/llm-exe"), {
      hasReport: true,
      pulls: [
        { number: 7, gate: { verdict: "blocked", problem: "Types: tsc" }, place: "hold" },
        { number: 8, gate: null, place: "ready" },
      ],
    });
    assert.deepEqual(await pageFor("tj/commander.js"), {
      hasReport: false,
      pulls: [
        { number: 7, gate: undefined, place: "ready" },
        { number: 8, gate: undefined, place: "ready" },
      ],
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the page itself is about no repository in particular", () =>
  withServer([1038], async (server) => {
    for (const path of ["/", "/app.js"]) {
      const { status, body } = await send(server, path);
      assert.equal(status, 200);
      assert.doesNotMatch(body, /llm-exe/);
    }
  }));

for (const [args, problem] of [
  [["--repo", "a/b"], /^Add --live to read a\/b from GitHub\n\nUsage: npm run web/],
  [["--rep", "a/b"], /^Unknown option '--rep'.*\n\nUsage: npm run web/],
] as const) {
  test(`explains the mistake in "npm run web -- ${args.join(" ")}"`, () => {
    const file = fileURLToPath(new URL("../../src/web/server.ts", import.meta.url));
    const { status, stderr } = spawnSync(process.execPath, [file, ...args], { encoding: "utf8" });
    assert.match(stderr, problem);
    assert.equal(status, 2);
  });
}

const refused: [string, string, Send, number][] = [
  ["another host name", "/api/queue", { headers: { host: "evil.test" } }, 403],
  ["a post from another site", "/api/ask", { method: "POST", headers: { ...fromPage, origin: "https://evil.test" }, body: "{}" }, 403],
  ["a post with no origin", "/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, 403],
  ["a form post", "/api/ask", { method: "POST", headers: { ...fromPage, "content-type": "text/plain" }, body: "{}" }, 415],
  ["broken JSON", "/api/ask", { method: "POST", headers: fromPage, body: "{" }, 400],
  ["an empty question", "/api/ask", { method: "POST", headers: fromPage, body: '{"question":" "}' }, 400],
  ["a pull request that isn't open", "/api/pulls/999/review", { method: "POST", headers: fromPage, body: "{}" }, 404],
  ["a file outside the page", "/../../package.json", {}, 404],
];

for (const [name, path, options, status] of refused) {
  test(`refuses ${name} without calling a provider`, () =>
    onWire(scripted([]), (wire) =>
      withServer([1038], async (server) => {
        assert.equal((await send(server, path, options)).status, status);
        assert.equal(wire.calls.length, 0);
      }),
    ));
}
