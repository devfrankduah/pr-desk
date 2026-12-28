import assert from "node:assert/strict";
import { test } from "node:test";
import {
  loadLiveQueue,
  loadSavedQueue,
  parseSavedQueue,
  sharedFiles,
} from "../../src/desk/queue.ts";
import { printable, queueView } from "../../src/desk/view.ts";
import { pullRequest, queueOf, rejection } from "./support.ts";

const saved = (changes: Record<string, unknown> = {}) => ({
  repo: "llm-exe/llm-exe",
  takenAt: "2026-12-23",
  pullRequests: [{ ...pullRequest(), diff: "+a", ...changes }],
});

test("reads a saved queue and its diffs", async () => {
  const { queue, diffs } = parseSavedQueue(saved({ review: "SOMETHING_NEW", mergeable: null }));
  assert.deepEqual(queue.pullRequests, [
    pullRequest({ review: "NONE", mergeable: "UNKNOWN" }),
  ]);
  assert.equal(await diffs(7), "+a");
  assert.deepEqual(Object.entries(Object(await rejection(diffs(8)))).length > 0, true);
});

for (const [name, value, message] of [
  ["no list", { repo: "a/b", takenAt: "x" }, "pullRequests should be a list"],
  ["a list on its own", [], "queue should be an object"],
  ["a number sent as text", saved({ number: "7" }), "pullRequests[0].number should be a whole number"],
  ["a missing title", saved({ title: undefined }), "pullRequests[0].title should be text"],
  ["a null body", saved({ body: null }), "pullRequests[0].body should be text"],
  ["a bad file", saved({ files: [{ path: "a" }] }), "pullRequests[0].files[0].additions should be a whole number"],
  ["a repository that isn't one", { ...saved(), repo: "a/{{title}}" }, '"a/{{title}}" is not an owner/name repository'],
  ["the same number twice", { ...saved(), pullRequests: [...saved().pullRequests, ...saved().pullRequests] }, "The queue lists the same pull request twice"],
] as const) {
  test(`names the problem in a queue with ${name}`, () => {
    assert.throws(() => parseSavedQueue(value), { code: "desk.queue", message });
  });
}

test("the saved copy that ships with PR desk loads", async () => {
  const { queue, diffs } = await loadSavedQueue();
  assert.equal(queue.repo, "llm-exe/llm-exe");
  assert.ok(queue.pullRequests.length > 0);
  for (const { number } of queue.pullRequests) assert.equal(typeof (await diffs(number)), "string");
});

test("reads a live queue through gh and fetches each diff once, when asked", async () => {
  const ran: string[][] = [];
  const { queue, diffs } = await loadLiveQueue("llm-exe/llm-exe", "2026-12-23", async (args) => {
    ran.push(args);
    if (args[1] === "diff") return "+live";
    return JSON.stringify([
      {
        ...pullRequest(),
        author: { login: "sam" },
        isDraft: false,
        reviewDecision: "",
        labels: [{ name: "bug" }],
        headRefName: "fix/list",
        isCrossRepository: true,
        statusCheckRollup: [
          { conclusion: "SUCCESS" },
          { conclusion: "NEUTRAL" },
          { conclusion: "SKIPPED" },
          { conclusion: "", status: "IN_PROGRESS" },
          { conclusion: "FAILURE" },
          { state: "SUCCESS" },
          { state: "PENDING" },
        ],
      },
    ]);
  });
  assert.deepEqual(queue.pullRequests, [
    pullRequest({
      review: "NONE",
      labels: ["bug"],
      fork: true,
      checks: { passed: 3, failed: 1, pending: 2 },
    }),
  ]);
  assert.deepEqual(ran[0]?.slice(0, 8), [
    "pr", "list", "--repo", "llm-exe/llm-exe", "--state", "open", "--limit", "100",
  ]);
  assert.equal(ran.length, 1);
  assert.deepEqual(await Promise.all([diffs(7), diffs(7)]), ["+live", "+live"]);
  assert.deepEqual(ran.slice(1), [["pr", "diff", "7", "--repo", "llm-exe/llm-exe"]]);
});

const livePullRequest = (number: number) => ({
  ...pullRequest({ number }),
  author: { login: "sam" },
  isDraft: false,
  headRefName: "fix/list",
  isCrossRepository: false,
});
const limitOf = (args: string[]) => Number(args[args.indexOf("--limit") + 1]);

test("says so when GitHub has more pull requests than were read", async () => {
  const gh = async (args: string[]) =>
    JSON.stringify(Array.from({ length: limitOf(args) }, (_, index) => livePullRequest(index)));
  const { queue } = await loadLiveQueue("a/b", "x", gh);
  assert.deepEqual([queue.pullRequests.length, queue.partial], [100, true]);
  // The copy kept for --offline still knows, and has no diffs to offer.
  const kept = parseSavedQueue(JSON.parse(JSON.stringify(queue)));
  assert.deepEqual(kept.queue, queue);
  assert.equal(String(await rejection(kept.diffs(7))), "QueueError: No diff for #7");
});

test("reads half as many when GitHub runs out of time, and only then", async () => {
  const limits: number[] = [];
  const failing = (status: string) => async (args: string[]) => {
    limits.push(limitOf(args));
    if (limitOf(args) > 50) throw new Error(`gh pr list failed: HTTP ${status}`);
    return JSON.stringify([livePullRequest(7)]);
  };
  const { queue } = await loadLiveQueue("a/b", "x", failing("504: Gateway Timeout"));
  assert.deepEqual([limits, queue.pullRequests.length, queue.partial], [[100, 50], 1, undefined]);
  await rejection(loadLiveQueue("a/b", "x", failing("404: Not Found")));
  assert.deepEqual(limits, [100, 50, 100]);
});

for (const repo of ["--web", "a/b; rm -rf x", "llm-exe", "a/b/c", ""]) {
  test(`won't pass "${repo}" to gh as a repository`, async () => {
    const error = await rejection(
      loadLiveQueue(repo, "x", () => Promise.reject(new Error("gh was run"))),
    );
    assert.equal(String(error), `QueueError: "${repo}" is not an owner/name repository`);
  });
}

test("doesn't count the bots' run logs as a shared file", () => {
  const files = ["src/a.ts", "scripts/agents/logs/tester.md"].map((path) => ({
    path,
    additions: 1,
    deletions: 0,
  }));
  assert.deepEqual(sharedFiles(pullRequest({ files }), pullRequest({ files })), ["src/a.ts"]);
});

test("strips what could take over a terminal", () => {
  assert.equal(printable("a\u001b[31mred\u001b[0m\u0007\u202eb\r\n\tc\u200b"), "ared" + "b\n\tc");
  const view = queueView(queueOf([pullRequest({ title: "\u001b[2JHi" })]).queue, []);
  assert.equal(
    view,
    `llm-exe/llm-exe: 1 open pull request on 2026-12-23

#7      approved       passing     -         Hi`,
  );
});
