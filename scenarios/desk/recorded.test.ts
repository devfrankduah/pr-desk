import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { matchesSnapshot } from "../../testing/snapshot.ts";
import { cassette } from "../../testing/wire.ts";
import { ask } from "../../src/desk/ask.ts";
import { findDuplicates } from "../../src/desk/duplicates.ts";
import type { Ledger } from "../../src/desk/ledger.ts";
import { fillTemplate, writeMessage } from "../../src/desk/message.ts";
import { chooseModel } from "../../src/desk/models.ts";
import { askPanel } from "../../src/desk/panel.ts";
import { explainPlan, planMerges } from "../../src/desk/plan.ts";
import { findPullRequest } from "../../src/desk/queue.ts";
import { loadScreenshot, readScreenshot } from "../../src/desk/screenshot.ts";
import { newSession, recap, rememberAnswer } from "../../src/desk/session.ts";
import { createReviewer } from "../../src/desk/triage.ts";
import { deskFor, onWire, realQueue } from "./support.ts";

/** What the providers billed, step by step. Durations change, so they go. */
const billed = (ledger: Ledger) => {
  const { totals, entries } = ledger.report();
  return {
    totals,
    steps: entries
      .map(({ ms: _ms, ...entry }) => entry)
      .sort((a, b) =>
        `${a.traceId} ${a.step}`.localeCompare(`${b.traceId} ${b.step}`),
      ),
  };
};

const screenshotFile = fileURLToPath(
  new URL("./ci-failure.png", import.meta.url),
);

test("triages three real pull requests", () =>
  onWire(cassette("desk/triage"), async () => {
    const desk = deskFor(await realQueue([1038, 1036, 1062]));
    const { reviews, failures } = await createReviewer(desk).triageAll(
      desk.queue.pullRequests,
    );
    assert.deepEqual(failures, []);
    matchesSnapshot("desk/triage", { reviews, billed: billed(desk.ledger) });
  }));

test("prepares one real pull request for a hand review", () =>
  onWire(cassette("desk/prepare"), async () => {
    const desk = deskFor(await realQueue([1038]));
    const preparation = await createReviewer(desk).prepare(
      findPullRequest(desk.queue, 1038),
      "model names that used to be rejected",
    );
    matchesSnapshot("desk/prepare", { preparation, billed: billed(desk.ledger) });
  }));

test("finds real pull requests that do the same job", () =>
  onWire(cassette("desk/duplicates"), async () => {
    const desk = deskFor(await realQueue([1062, 1046, 1038, 1036, 1037]));
    const found = await findDuplicates(desk, { maxPairs: 2 });
    matchesSnapshot("desk/duplicates", { ...found, billed: billed(desk.ledger) });
  }));

test("answers what breaks if one is merged, then recaps the talk", () =>
  onWire(cassette("desk/ask"), async () => {
    const desk = deskFor(await realQueue([1062, 1046, 1038]));
    const session = newSession(desk.queue);
    const question = "What breaks if I merge #1062? Check what else changes its files.";
    const answer = await ask(desk, question, { limits: { turns: 3, diffs: 1 } });
    rememberAnswer(session, question, answer.text);
    const summary = await recap(desk, session);
    matchesSnapshot("desk/ask", { answer, summary, billed: billed(desk.ledger) });
  }));

test("polls five hosted providers", () =>
  onWire(cassette("desk/panel"), async () => {
    const desk = deskFor(await realQueue([1038]));
    const members = ["openai", "anthropic", "google", "xai", "deepseek"].map(
      (provider) => chooseModel(provider),
    );
    const result = await askPanel(desk, members, findPullRequest(desk.queue, 1038));
    matchesSnapshot("desk/panel", { result, billed: billed(desk.ledger) });
  }));

test("reads a screenshot", () =>
  onWire(cassette("desk/screenshot"), async () => {
    const desk = deskFor(await realQueue([1036]));
    const seen = await readScreenshot(
      desk,
      findPullRequest(desk.queue, 1036),
      await loadScreenshot(screenshotFile),
    );
    matchesSnapshot("desk/screenshot", { seen, billed: billed(desk.ledger) });
  }));

test("explains a merge order and drafts the message", () =>
  onWire(cassette("desk/plan-and-message"), async () => {
    const desk = deskFor(await realQueue([1062, 1046, 1038, 1036, 1037]));
    const { steps } = await planMerges(desk, {
      pullRequests: desk.queue.pullRequests,
      risks: [{ number: 1062, risk: 3, breaking: false }],
      duplicates: [{ left: 1062, right: 1046, keep: 1062 }],
    });
    const explanation = await explainPlan(desk, steps);
    const message = await writeMessage(desk, steps, "Maya");
    // Whatever the model wrote, the facts in it come from the plan.
    for (const line of fillTemplate("{{ready}}", steps).split("\n")) {
      assert.equal(message.text.split(line).length, 2, line);
    }
    matchesSnapshot("desk/plan-and-message", {
      steps,
      explanation,
      message,
      billed: billed(desk.ledger),
    });
  }));
