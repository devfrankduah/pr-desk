import assert from "node:assert/strict";
import { test } from "node:test";
import { scripted } from "../../testing/wire.ts";
import type { WireReply } from "../../testing/wire.ts";
import { embedQueue } from "../../src/desk/duplicates.ts";
import { explainFailure, failureForLog } from "../../src/desk/failures.ts";
import type { Failure } from "../../src/desk/failures.ts";
import { explainPlan, orderQueue } from "../../src/desk/plan.ts";
import {
  anthropicReply,
  deskFor,
  errorReply,
  geminiReply,
  journal,
  onWire,
  openAiReply,
  pullRequest,
  queueOf,
  rejection,
  says,
} from "./support.ts";
import type { DeskOptions } from "./support.ts";

const loaded = queueOf([pullRequest()]);
const { steps } = orderQueue({
  pullRequests: loaded.queue.pullRequests,
  risks: [],
  duplicates: [],
});

/** explainPlan makes one call, so each reply here is one attempt. */
const failWith = (replies: (WireReply | Error)[], options: DeskOptions = {}) =>
  onWire(scripted(replies), async ({ calls }) => {
    const desk = deskFor(loaded, options);
    const error = await rejection(explainPlan(desk, steps));
    return {
      error,
      failure: explainFailure(error),
      attempts: calls.length,
      entry: journal(desk)[0],
      totals: desk.ledger.report().totals,
    };
  });

test("waits out one rate limit and counts the retry", () =>
  onWire(
    scripted([errorReply(429, "Slow down"), says(" One is ready. ")]),
    async ({ calls }) => {
      const desk = deskFor(loaded);
      assert.equal(await explainPlan(desk, steps), "One is ready.");
      assert.deepEqual(calls[0], calls[1]);
      assert.deepEqual(journal(desk), [
        {
          step: "explain-plan",
          traceId: "run-1/plan",
          outcome: "ok",
          errorCode: null,
          retries: 1,
          inputTokens: 100,
          outputTokens: 20,
          usd: 0.00002,
          listenerErrors: [],
        },
      ]);
    },
  ));

const blockedPrompt: WireReply = {
  body: {
    promptFeedback: { blockReason: "SAFETY" },
    usageMetadata: { promptTokenCount: 5, totalTokenCount: 5 },
  },
};
const proxyPage: WireReply = {
  headers: { "content-type": "text/html" },
  body: "<html>Log in to the proxy</html>",
};

const cases: [
  name: string,
  replies: (WireReply | Error)[],
  options: DeskOptions,
  expected: Failure,
][] = [
  [
    "a prompt Gemini blocked",
    [blockedPrompt, blockedPrompt],
    { model: "google" },
    {
      code: "llm.invalid_response_shape",
      summary: "google.chat sent no usable answer",
      advice:
        "Invalid response from google.chat: expected a non-empty candidates array. Prompt was blocked: SAFETY",
      tryAgain: true,
    },
  ],
  [
    "a login page from a proxy",
    [proxyPage, proxyPage],
    {},
    {
      code: "llm.invalid_response_shape",
      summary: "openai.chat sent no usable answer",
      advice: "Invalid response from openai.chat: expected a non-empty choices array",
      tryAgain: true,
    },
  ],
  [
    "a rate limit that says how long to wait",
    [1, 2].map(() => errorReply(429, "Slow down", { "retry-after": "2" })),
    {},
    {
      code: "llm.provider_rate_limited",
      summary: "openai.chat is rate limiting us",
      advice: "It asked us to wait 2s.",
      tryAgain: true,
    },
  ],
  [
    "a rate limit that doesn't",
    [1, 2].map(() => errorReply(429, "Slow down")),
    { model: "deepseek" },
    {
      code: "llm.provider_rate_limited",
      summary: "deepseek.chat is rate limiting us",
      advice: "Wait a minute, or pick another provider with --model.",
      tryAgain: true,
    },
  ],
  [
    "a rejected key, without a second try",
    [errorReply(401, "Incorrect API key provided")],
    {},
    {
      code: "llm.provider_auth_failed",
      summary: "openai.chat rejected the API key",
      advice: "Check the key in your environment and its access to this model.",
      tryAgain: false,
    },
  ],
  [
    "a refused request, without a second try",
    [errorReply(400, "Unsupported value: 'effort'")],
    { model: "anthropic" },
    {
      code: "llm.provider_invalid_request",
      summary: "anthropic.chat refused the request",
      advice: "Unsupported value: 'effort'",
      tryAgain: false,
    },
  ],
  [
    "a provider that is down",
    [errorReply(503, "Overloaded"), errorReply(503, "Overloaded")],
    { model: "xai" },
    {
      code: "llm.provider_unavailable",
      summary: "Could not reach xai.chat",
      advice: "It answered with status 503.",
      tryAgain: true,
    },
  ],
  [
    "a provider that never answers, without paying for a second try",
    [{ ...says("late"), delayMs: 5_000 }],
    { limits: { timeout: 40 } },
    {
      code: "request.timeout",
      summary: "No answer within 1s",
      advice: "The request was dropped, but the provider may still bill it.",
      tryAgain: true,
    },
  ],
];

for (const [name, replies, options, expected] of cases) {
  test(`explains ${name}`, async () => {
    const { failure, attempts, entry } = await failWith(replies, options);
    assert.deepEqual(failure, expected);
    assert.equal(attempts, replies.length);
    assert.deepEqual(
      [entry?.outcome, entry?.errorCode, entry?.usd],
      ["failed", expected.code, 0],
    );
  });
}

// The code is left out: see findings.test.ts for what llm-exe calls this.
test("explains a server that isn't running", async () => {
  const down = new TypeError("fetch failed");
  const { failure, attempts } = await failWith([down, down], { model: "local" });
  const { code: _code, ...explained } = failure;
  assert.deepEqual(explained, {
    summary: "Could not reach desk.local",
    advice: "Check that it is running and that you are online.",
    tryAgain: true,
  });
  assert.equal(attempts, 2);
});

test("counts a dropped request at its worst case, because it may be billed", async () => {
  const { totals } = await failWith([{ ...says("late"), delayMs: 5_000 }], {
    limits: { timeout: 40 },
  });
  assert.equal(totals.calls, 1);
  // 300 reply tokens at $0.50 per million, plus the prompt.
  assert.ok(totals.usd > 0.00015 && totals.usd < 0.0003, String(totals.usd));
});

for (const [name, reply, model] of [
  ["an empty reply", says(""), "openai"],
  ["blank space", says(" \n "), "openai"],
  ["null content", openAiReply({ content: null }), "openai"],
  ["no content blocks", anthropicReply([]), "anthropic"],
  ["an empty part", geminiReply(""), "google"],
  // llm-exe drops OpenAI's refusal text, so the reason can't be shown.
  ["an OpenAI refusal", openAiReply({ content: null, refusal: "I can't help." }), "openai"],
  ["a Claude refusal", anthropicReply([], "refusal"), "anthropic"],
] as const) {
  test(`asks to try again after ${name}`, async () => {
    const { failure } = await failWith([reply], { model });
    assert.deepEqual(failure, {
      code: "desk.unusable_reply",
      summary: "The model gave no explanation",
      advice: "Ask again, or pick another model with --model.",
      tryAgain: true,
    });
  });
}

test("reports a rate limited embedding under its own code", () =>
  onWire(
    scripted([errorReply(429, "Slow down"), errorReply(429, "Slow down")]),
    async () => {
      const error = await rejection(
        embedQueue(deskFor(loaded), loaded.queue.pullRequests, { maxDelay: 0 }),
      );
      assert.deepEqual(explainFailure(error), {
        code: "embedding.provider_rate_limited",
        summary: "openai.embedding is rate limiting us",
        advice: "Wait a minute, or pick another provider with --model.",
        tryAgain: true,
      });
    },
  ));

// A made-up key in the shape Google uses. llm-exe recognizes keys by shape, and
// so do secret scanners, so the whole key is never written here.
const leakedKey = `AIza${"SyD3x".repeat(7)}`;

test("never writes an API key to the log", async () => {
  for (const reply of [
    errorReply(401, `API key ${leakedKey} is not valid`),
    errorReply(400, `Bad request: ?key=${leakedKey}`),
  ]) {
    const { error, failure } = await failWith([reply], { model: "google" });
    const { text, record } = failureForLog(error);
    const written = [text, JSON.stringify(record), JSON.stringify(failure)].join("\n");
    assert.ok(!written.includes(leakedKey), written);
    assert.ok(!written.includes(process.env.GEMINI_API_KEY ?? "no key"), written);
    assert.match(text, /generativelanguage\.googleapis\.com/);
  }
});

test("writes a log record that survives JSON", async () => {
  const { error } = await failWith([errorReply(400, "Bad model")]);
  const { record } = failureForLog(error);
  assert.deepEqual(JSON.parse(JSON.stringify(record)), record);
  assert.ok(typeof record === "object" && record !== null && "code" in record);
  assert.equal(record.code, "llm.provider_invalid_request");
});

test("calls anything it doesn't know a bug in PR desk", () => {
  const unknown = (summary: string) => ({
    code: "desk.unexpected",
    summary,
    advice: "This is a bug in PR desk.",
    tryAgain: false,
  });
  assert.deepEqual(explainFailure(new TypeError("x is undefined")), unknown("x is undefined"));
  assert.deepEqual(explainFailure("just text"), unknown("just text"));
  assert.deepEqual(explainFailure(undefined), unknown("undefined"));
});
