import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { scripted } from "../../testing/wire.ts";
import type { Preparation, Triage } from "../../src/desk/triage.ts";
import {
  conversationSoFar,
  forgetConversation,
  loadSession,
  mergeByNumber,
  newSession,
  readWork,
  recap,
  refreshSession,
  rememberAnswer,
  saveSession,
  savedAnswer,
  updateWork,
} from "../../src/desk/session.ts";
import { deskFor, field, onWire, pullRequest, queueOf, rejection, says } from "./support.ts";

const { queue } = queueOf([pullRequest(), pullRequest({ number: 8 })]);
const nothing = { reviews: [], preparations: [], duplicates: null, plan: null, message: null };

const review = (number: number, changes: Partial<Triage> = {}): Triage => ({
  number,
  updatedAt: "2026-12-02T00:00:00Z",
  summary: "Keeps the {{last}} item.",
  area: "parser",
  behaviorChange: true,
  reasons: ["r"],
  breaking: false,
  risk: 2,
  kind: "bugfix",
  ...changes,
});
const preparation: Preparation & { number: number; updatedAt: string } = {
  number: 7,
  updatedAt: "2026-12-02T00:00:00Z",
  checkByHand: ["c"],
  facts: [{ key: "k", value: "v" }],
  release: { semver: "patch", needsDocs: "no", releaseNote: "n" },
  readFirst: ["a.ts"],
  repro: { code: "x\n", language: "ts", from: "model" },
};

async function inFolder(work: (file: string, folder: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "pr-desk-"));
  try {
    await work(join(folder, "deep/session.json"), folder);
  } finally {
    await rm(folder, { recursive: true });
  }
}

const talk = [
  { role: "user", content: "What is {{x}}?" },
  { role: "assistant", content: "It's \"{{y}}\" & <b>." },
];

test("comes back from disk exactly as it was saved", () =>
  inFolder(async (file, folder) => {
    const session = newSession(queue);
    assert.deepEqual(readWork(session), nothing);
    const work = {
      reviews: [review(7)],
      preparations: [preparation],
      duplicates: [{ left: 7, right: 8, similarity: 0.9, shared: ["a.ts"], keep: 7, why: "w" }],
      plan: { steps: [], explanation: "Because {{z}}." },
      message: "Hi",
    };
    updateWork(session, work);
    rememberAnswer(session, "What is {{x}}?", "It's \"{{y}}\" & <b>.");
    await saveSession(session, file);
    await saveSession(session, file);
    assert.deepEqual(await readdir(join(folder, "deep")), ["session.json"]);

    const loaded = await loadSession(queue, file);
    assert.equal(loaded.stale, false);
    assert.deepEqual(readWork(loaded), work);
    assert.deepEqual(conversationSoFar(loaded), talk);
    assert.deepEqual(loaded.state.serialize(), session.state.serialize());

    // A restored session has to keep working, not only look right.
    rememberAnswer(loaded, "And then?", "Nothing.");
    updateWork(loaded, { message: null });
    assert.equal(conversationSoFar(loaded).length, 4);
    assert.equal(readWork(loaded).message, null);
    assert.equal(conversationSoFar(session).length, 2);
  }));

test("starts fresh without a file, or for another repository", () =>
  inFolder(async (file) => {
    assert.deepEqual(readWork(await loadSession(queue, file)), nothing);
    const session = newSession({ ...queue, repo: "someone/else" });
    updateWork(session, { message: "Hi" });
    await saveSession(session, file);
    assert.deepEqual(readWork(await loadSession(queue, file)), nothing);
  }));

for (const [name, content] of [
  ["isn't JSON", "{ half"],
  ["has no work in it", JSON.stringify({ dialogues: {}, context: {}, attributes: {} })],
  [
    "has the wrong work in it",
    JSON.stringify(newSession(queue).state.serialize()).replace('"reviews":[]', '"reviews":5'),
  ],
] as const) {
  test(`refuses a file that ${name}`, () =>
    inFolder(async (_file, folder) => {
      const file = join(folder, "broken.json");
      await writeFile(file, content);
      const error = await rejection(loadSession(queue, file));
      assert.ok(typeof error === "object" && error !== null && "code" in error);
      assert.equal(error.code, "desk.session");
      // The broken file is evidence, so it is left alone.
      assert.equal(await readFile(file, "utf8"), content);
    }));
}

test("keeps only what still holds when the queue changes", () =>
  inFolder(async (file) => {
    const session = newSession(queue);
    updateWork(session, {
      reviews: [review(8), review(7), review(99)],
      preparations: [preparation],
      duplicates: [],
      plan: { steps: [], explanation: "" },
      message: "Hi",
    });
    rememberAnswer(session, "Q", "A");
    await saveSession(session, file);
    const later = {
      ...queue,
      takenAt: "2026-12-24",
      pullRequests: [pullRequest(), pullRequest({ number: 8, updatedAt: "2026-12-24T00:00:00Z" })],
    };
    const loaded = await loadSession(later, file);
    assert.equal(loaded.stale, true);
    refreshSession(loaded, later);
    assert.equal(loaded.stale, false);
    // #8 was pushed to and #99 is closed.
    assert.deepEqual(readWork(loaded), {
      ...nothing,
      reviews: [review(7)],
      preparations: [preparation],
    });
    assert.deepEqual(conversationSoFar(loaded), []);
  }));

test("replaces a review of the same pull request", () => {
  assert.deepEqual(
    mergeByNumber([review(7), review(9)], [review(7, { risk: 9 }), review(8)]).map(
      ({ number, risk }) => [number, risk],
    ),
    [
      [9, 2],
      [8, 2],
      [7, 9],
    ],
  );
});

test("finds the latest answer to the same question", () => {
  const session = newSession(queue);
  rememberAnswer(session, "What about #7?", "First.");
  rememberAnswer(session, "First.", "Echo.");
  rememberAnswer(session, "what about #7? ", "Second.");
  assert.equal(savedAnswer(session, " WHAT about #7?"), "Second.");
  assert.equal(savedAnswer(session, "Second."), null);
  assert.equal(savedAnswer(session, "What about #8?"), null);
  forgetConversation(session);
  assert.equal(savedAnswer(session, "What about #7?"), null);
});

test("sums up the talk once, until something new is asked", () =>
  onWire(scripted([says(" They asked about x. "), says("And more.")]), async ({ calls }) => {
    const desk = deskFor(queueOf([]));
    const session = newSession(queue);
    assert.equal(await recap(desk, session), null);
    rememberAnswer(session, "What is {{x}}?", "It's \"{{y}}\" & <b>.");
    assert.equal(await recap(desk, session), "They asked about x.");
    assert.equal(await recap(desk, session), "They asked about x.");
    assert.equal(calls.length, 1);
    assert.deepEqual(field(calls[0], "messages"), [
      {
        role: "system",
        content: "You summarize a conversation between a maintainer and an assistant.",
      },
      {
        role: "user",
        content: `Conversation:
Maintainer: What is {{x}}?
PR desk: It's "{{y}}" & <b>.

Sum it up in two sentences or less: what was asked, and what was decided.`,
      },
    ]);
    rememberAnswer(session, "Anything else?", "No.");
    assert.equal(await recap(desk, session), "And more.");
  }));
