import assert from "node:assert/strict";
import { test } from "node:test";
import { scripted } from "../../testing/wire.ts";
import { settle } from "../../src/desk/desk.ts";
import { explainFailure } from "../../src/desk/failures.ts";
import { Ledger } from "../../src/desk/ledger.ts";
import { explainPlan, planMerges } from "../../src/desk/plan.ts";
import { createReviewer } from "../../src/desk/triage.ts";
import {
  answering,
  deskFor,
  goodTriage,
  journal,
  onWire,
  openAiReply,
  pullRequest,
  queueOf,
  rejection,
  says,
  times,
} from "./support.ts";

const loaded = queueOf([pullRequest()]);
const request = { pullRequests: loaded.queue.pullRequests, risks: [], duplicates: [] };

test("stops at the call limit, even for calls made side by side", () =>
  onWire(scripted(times(2, answering(goodTriage))), async ({ calls }) => {
    const desk = deskFor(loaded, { budget: { calls: 2, usd: 1 } });
    const error = await rejection(createReviewer(desk).triage(pullRequest()));
    assert.equal(explainFailure(error).code, "desk.budget_reached");
    assert.equal(explainFailure(error).summary, "This run is limited to 2 calls");
    // The two that were allowed finish after the failure is reported.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(calls.length, 2);
    assert.equal(desk.ledger.report().totals.calls, 2);
  }));

test("refuses a call that could pass the limit, without sending it", () =>
  onWire(scripted([]), async ({ calls }) => {
    const desk = deskFor(loaded, { budget: { calls: 60, usd: 0.0001 } });
    const { steps } = await planMerges(desk, request);
    assert.deepEqual(explainFailure(await rejection(explainPlan(desk, steps))), {
      code: "desk.budget_reached",
      summary: "The next call could pass this run's $0.0001 limit",
      advice: "Spent $0.0000 over 0 calls. Raise the limit with --budget.",
      tryAgain: false,
    });
    assert.equal(calls.length, 0);
    assert.equal(desk.ledger.report().totals.usd, 0);
    // Written down like any other failure, with the step that hit the limit.
    assert.deepEqual(
      journal(desk).map(({ step, outcome }) => [step, outcome]),
      [
        ["orderQueue", "ok"],
        ["explain-plan", "failed"],
      ],
    );
  }));

test("sets money aside for calls that are still running", async () => {
  const ledger = new Ledger("run-1", { calls: 10, usd: 0.0005 });
  const price = { input: 0, output: 1 };
  let answer = (_tokens: number) => {};
  const slow = ledger.spend(
    price,
    { input: 0, output: 300 },
    () => new Promise<number>((resolve) => (answer = resolve)),
    (output) => ({ input_tokens: 0, output_tokens: output, total_tokens: output }),
  );
  const spend = () =>
    ledger.spend(
      price,
      { input: 0, output: 300 },
      async () => 10,
      (output) => ({ input_tokens: 0, output_tokens: output, total_tokens: output }),
    );
  // 300 of 500 micro-dollars are spoken for, so another 300 don't fit.
  assert.equal((await settle(spend())).ok, false);
  answer(10);
  await slow;
  // The first one cost 10 in the end, so now they do.
  assert.equal((await settle(spend())).ok, true);
  assert.deepEqual(ledger.report().totals, {
    calls: 2,
    inputTokens: 0,
    outputTokens: 20,
    cachedTokens: 0,
    usd: 0.00002,
  });
});

test("counts tokens the provider read from its cache", () =>
  onWire(
    scripted([openAiReply({ content: "Because." }, { input: 1000, output: 10, cached: 400 })]),
    async () => {
      const desk = deskFor(loaded);
      const { steps } = await planMerges(desk, request);
      await explainPlan(desk, steps);
      const { totals } = desk.ledger.report();
      assert.deepEqual(
        [totals.inputTokens, totals.outputTokens, totals.cachedTokens],
        [1000, 10, 400],
      );
      // Cached tokens are charged in full, which errs on the high side.
      assert.equal(totals.usd.toFixed(6), "0.000105");
    },
  ));

test("hands out copies, so a caller can't change the books", () =>
  onWire(scripted([says("Because.")]), async () => {
    const desk = deskFor(loaded);
    const { steps } = await planMerges(desk, request);
    await explainPlan(desk, steps);
    const report = desk.ledger.report();
    report.totals.usd = 0;
    report.entries.length = 0;
    assert.equal(desk.ledger.report().totals.usd, 0.00002);
    assert.equal(desk.ledger.report().entries.length, 2);
  }));
