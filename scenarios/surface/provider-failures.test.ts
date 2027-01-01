import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createChatPrompt,
  createLlmExecutor,
  createOpenAiCompatibleConfiguration,
  useLlm,
  useLlmConfiguration,
} from "llm-exe";
import type { BaseLlm } from "llm-exe";
import {
  anthropicReply,
  asRecord,
  assertNoSecrets,
  exchange,
  failureOf,
  geminiReply,
  llamaReply,
  ollamaReply,
  openAiReply,
  thrownBy,
  withWire,
} from "./_support.ts";
import type { Reply } from "./_support.ts";
import type { WireReply } from "../../testing/wire.ts";

type Limits = {
  timeout?: number;
  numOfAttempts?: number;
  maxDelay?: number;
};

type Provider = {
  name: string;
  llm: (limits?: Limits) => BaseLlm;
  ok: WireReply;
  /** The error body this provider really sends for a status. */
  errorBody: (status: number, message: string) => unknown;
  type: (status: number) => string | undefined;
};

const quick = { maxDelay: 0 };
const claudeOnBedrock = "us.anthropic.claude-sonnet-4-v2:0";
const llamaOnBedrock = "us.meta.llama3-8b-instruct-v1:0";

const openAiTypes: Record<number, string> = {
  400: "invalid_request_error",
  401: "authentication_error",
  429: "rate_limit_exceeded",
};
const anthropicTypes: Record<number, string> = {
  400: "invalid_request_error",
  401: "authentication_error",
  403: "permission_error",
  404: "not_found_error",
  429: "rate_limit_error",
  500: "api_error",
  529: "overloaded_error",
};
const openAiError = (status: number, message: string) => ({
  error: {
    message,
    type: openAiTypes[status] ?? "server_error",
    param: null,
    code: null,
  },
});
const openAiType = (status: number) => openAiTypes[status] ?? "server_error";
const anthropicError = (status: number, message: string) => ({
  type: "error",
  error: { type: anthropicTypes[status] ?? "api_error", message },
  request_id: "req_1",
});
const anthropicType = (status: number) => anthropicTypes[status] ?? "api_error";

const providers: Provider[] = [
  {
    name: "OpenAI",
    llm: (limits) => useLlm("openai.gpt-6-astra", { ...quick, ...limits }),
    ok: openAiReply(),
    errorBody: openAiError,
    type: openAiType,
  },
  {
    name: "xAI",
    llm: (limits) => useLlm("xai.grok-4.7", { ...quick, ...limits }),
    ok: openAiReply(),
    errorBody: openAiError,
    type: openAiType,
  },
  {
    name: "DeepSeek",
    llm: (limits) => useLlm("deepseek.flash", { ...quick, ...limits }),
    ok: openAiReply(),
    errorBody: openAiError,
    type: openAiType,
  },
  {
    name: "Anthropic",
    llm: (limits) =>
      useLlm("anthropic.claude-sonnet-5", { ...quick, ...limits }),
    ok: anthropicReply(),
    errorBody: anthropicError,
    type: anthropicType,
  },
  {
    name: "Gemini",
    llm: (limits) => useLlm("google.gemini-3.8-flash", { ...quick, ...limits }),
    ok: geminiReply(),
    errorBody: (code, message) => ({
      error: { code, message, status: "FAILED_PRECONDITION" },
    }),
    type: () => "FAILED_PRECONDITION",
  },
  {
    name: "Ollama",
    llm: (limits) => useLlm("ollama.qwen3", { ...quick, ...limits }),
    ok: ollamaReply(),
    errorBody: (_status, message) => ({ error: message }),
    type: () => undefined,
  },
  {
    name: "Bedrock Anthropic",
    llm: (limits) =>
      useLlm("amazon:anthropic.chat.v1", {
        model: claudeOnBedrock,
        ...quick,
        ...limits,
      }),
    ok: anthropicReply(),
    errorBody: (_status, message) => ({ message }),
    type: () => undefined,
  },
  {
    name: "Bedrock Meta",
    llm: (limits) =>
      useLlm("amazon:meta.chat.v1", {
        model: llamaOnBedrock,
        ...quick,
        ...limits,
      }),
    ok: llamaReply(),
    errorBody: (_status, message) => ({ message }),
    type: () => undefined,
  },
];

// ------------------------------------------------------------- HTTP statuses

type StatusCase = {
  status: number;
  code: string;
  category: string;
  /** Deterministic failures are not worth a second paid call. */
  calls: 1 | 2;
};

const statuses: StatusCase[] = [
  { status: 400, code: "llm.provider_invalid_request", category: "llm", calls: 1 },
  { status: 401, code: "llm.provider_auth_failed", category: "llm", calls: 1 },
  { status: 403, code: "llm.provider_auth_failed", category: "llm", calls: 1 },
  { status: 404, code: "llm.provider_http_error", category: "llm", calls: 2 },
  { status: 429, code: "llm.provider_rate_limited", category: "llm", calls: 2 },
  { status: 500, code: "llm.provider_unavailable", category: "llm", calls: 2 },
  { status: 529, code: "llm.provider_unavailable", category: "llm", calls: 2 },
];

for (const provider of providers) {
  for (const row of statuses) {
    test(`${provider.name} ${row.status} is ${row.code} after ${row.calls} call(s)`, async () => {
      const llm = provider.llm();
      const reply: WireReply = {
        status: row.status,
        body: provider.errorBody(row.status, "The provider said no."),
      };
      await withWire(Array(row.calls).fill(reply), async (wire) => {
        const { error, code, category, message, context } = await failureOf(
          () => llm.call("Hello"),
        );
        assert.equal(code, row.code);
        assert.equal(category, row.category);
        assert.equal(context.status, row.status);
        assert.equal(message.includes("The provider said no."), true, message);
        assert.equal(message.includes(String(row.status)), true, message);
        const detail = asRecord(context.providerError);
        assert.equal(detail.message, "The provider said no.");
        assert.equal(detail.status, row.status);
        assert.equal(detail.providerType, provider.type(row.status));
        assert.equal(wire.calls.length, row.calls);
        const { metrics } = llm.getMetadata();
        assert.equal(metrics.total_calls, 1);
        assert.equal(metrics.total_call_error, 1);
        assert.equal(metrics.total_call_success, 0);
        assertNoSecrets(error, llm.getMetadata());
      });
    });
  }

  test(`${provider.name} recovers when the second attempt works`, async () => {
    const llm = provider.llm();
    await withWire(
      [
        { status: 500, body: provider.errorBody(500, "Try again.") },
        provider.ok,
      ],
      async (wire) => {
        const result = await llm.call("Hello");
        assert.equal(result.getResultText(), "Hi");
        assert.deepEqual(wire.calls[1]?.body, wire.calls[0]?.body);
        const { metrics } = llm.getMetadata();
        assert.equal(metrics.total_calls, 1);
        assert.equal(metrics.total_call_retry, 1);
        assert.equal(metrics.total_call_success, 1);
      },
    );
  });

  test(`${provider.name} retries a dropped connection`, async () => {
    const llm = provider.llm({ numOfAttempts: 3 });
    const dropped = new TypeError("fetch failed");
    await withWire([dropped, dropped, dropped], async (wire) => {
      const { error, code, context } = await failureOf(() => llm.call("Hello"));
      assert.equal(code, "llm.provider_http_error");
      assert.equal(context.status, undefined);
      assert.equal(wire.calls.length, 3);
      assertNoSecrets(error, llm.getMetadata());
    });
  });

  test(`${provider.name} times out once and does not pay for a retry`, async () => {
    const llm = provider.llm({ timeout: 25, numOfAttempts: 3 });
    await withWire([{ ...provider.ok, delayMs: 400 }], async (wire) => {
      const { error, code, category, context } = await failureOf(() =>
        llm.call("Hello"),
      );
      assert.equal(code, "request.timeout");
      assert.equal(category, "request");
      assert.equal(context.timeout, 25);
      assert.equal(wire.calls.length, 1);
      assertNoSecrets(error, llm.getMetadata());
    });
  });

  test(`${provider.name} turns an HTML error page into a typed error`, async () => {
    const llm = provider.llm({ numOfAttempts: 1 });
    const page: WireReply = {
      status: 502,
      headers: { "content-type": "text/html" },
      body: "<html><body><h1>502 Bad Gateway</h1></body></html>",
    };
    await withWire([page], async () => {
      const { error, code, context } = await failureOf(() => llm.call("Hello"));
      assert.equal(code, "llm.provider_unavailable");
      assert.equal(context.status, 502);
      assertNoSecrets(error, llm.getMetadata());
    });
  });

  test(`${provider.name} turns an empty error body into a typed error`, async () => {
    const llm = provider.llm({ numOfAttempts: 1 });
    await withWire([{ status: 503, body: "" }], async () => {
      const { code, context } = await failureOf(() => llm.call("Hello"));
      assert.equal(code, "llm.provider_unavailable");
      assert.equal(context.status, 503);
    });
  });

  test(`${provider.name} keeps every secret out of an error that echoes them`, async () => {
    const llm = provider.llm({ numOfAttempts: 1 });
    const echo = [
      `x-api-key: ${process.env.ANTHROPIC_API_KEY}`,
      `https://example.test/?key=${process.env.GEMINI_API_KEY}`,
      `Authorization: Bearer ${process.env.XAI_API_KEY}`,
      `Bearer ${process.env.DEEPSEEK_API_KEY}`,
    ].join(" ");
    await withWire(
      [{ status: 401, body: provider.errorBody(401, echo) }],
      async () => {
        const { error } = await failureOf(() => llm.call("Hello"));
        assertNoSecrets(error, llm.getMetadata());
      },
    );
  });
}

// ------------------------------------------------------------------- timing

const elapsed = async (run: () => Promise<unknown>) => {
  const start = performance.now();
  await run();
  return performance.now() - start;
};

function assertBetween(ms: number, low: number, high: number) {
  assert.equal(ms >= low && ms <= high, true, `${ms}ms, not ${low} to ${high}`);
}

const limited = (retryAfter?: string): WireReply => ({
  status: 429,
  ...(retryAfter === undefined ? {} : { headers: { "retry-after": retryAfter } }),
  body: openAiError(429, "Rate limit reached."),
});

test("retry-after in seconds makes a retry wait at least that long", async () => {
  // Above the plain first wait of 500 ms, so only the header explains it.
  const llm = useLlm("openai.gpt-6-astra");
  await withWire([limited("0.7"), openAiReply()], async () => {
    assertBetween(await elapsed(() => llm.call("Hello")), 690, 1100);
  });
});

test("retry-after as a date makes a retry wait too", async () => {
  const llm = useLlm("openai.gpt-6-astra", { maxDelay: 650 });
  const later = new Date(Date.now() + 60_000).toUTCString();
  await withWire([limited(later), openAiReply()], async () => {
    assertBetween(await elapsed(() => llm.call("Hello")), 640, 1050);
  });
});

test("maxDelay caps a long retry-after", async () => {
  const llm = useLlm("openai.gpt-6-astra", { maxDelay: 60 });
  await withWire([limited("3600"), openAiReply()], async () => {
    assertBetween(await elapsed(() => llm.call("Hello")), 50, 350);
  });
});

test("maxDelay 0 retries at once", async () => {
  const llm = useLlm("openai.gpt-6-astra", { maxDelay: 0, numOfAttempts: 4 });
  await withWire(
    [limited(), limited(), limited(), openAiReply()],
    async () => {
      assertBetween(await elapsed(() => llm.call("Hello")), 0, 120);
    },
  );
});

test("The wait doubles on each retry up to maxDelay", async () => {
  const llm = useLlm("openai.gpt-6-astra", { maxDelay: 100, numOfAttempts: 4 });
  // 100 + 100 + 100: the first wait is already at the cap.
  await withWire(
    [limited(), limited(), limited(), openAiReply()],
    async () => {
      assertBetween(await elapsed(() => llm.call("Hello")), 290, 650);
    },
  );
});

test("Full jitter never waits longer than the plain back-off", async () => {
  const llm = useLlm("openai.gpt-6-astra", { maxDelay: 80, jitter: "full" });
  await withWire([limited(), openAiReply()], async () => {
    assertBetween(await elapsed(() => llm.call("Hello")), 0, 300);
  });
});

test("A 429 reports how long the provider asked to wait", async () => {
  const llm = useLlm("openai.gpt-6-astra", { numOfAttempts: 1 });
  await withWire([limited("2")], async () => {
    const { context } = await failureOf(() => llm.call("Hello"));
    const detail = asRecord(context.providerError);
    assert.equal(detail.retryAfterMs, 2000);
    assert.equal(detail.retryable, true);
    assert.deepEqual(asRecord(context.responseHeaders)["retry-after"], "2");
  });
});

test(
  "Metrics count only the retries that were made",
  { todo: "total_call_retry also counts the last failure, which nothing retries" },
  async () => {
    const llm = useLlm("openai.gpt-6-astra", { maxDelay: 0, numOfAttempts: 3 });
    await withWire([limited(), limited(), limited()], () =>
      failureOf(() => llm.call("Hello")),
    );
    assert.equal(llm.getMetadata().metrics.total_call_retry, 2);
  },
);

test("numOfAttempts 1 never retries", async () => {
  const llm = useLlm("openai.gpt-6-astra", { numOfAttempts: 1 });
  await withWire([limited()], async (wire) => {
    assert.equal(
      (await failureOf(() => llm.call("Hello"))).code,
      "llm.provider_rate_limited",
    );
    assert.equal(wire.calls.length, 1);
  });
});

test(
  "A prompt Gemini blocked isn't sent again",
  { todo: "llm.invalid_response_shape is always retried, so a blocked prompt is sent and billed twice" },
  async () => {
    const blocked = { body: { promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 3, totalTokenCount: 3 } } };
    await withWire([blocked], () =>
      failureOf(() => useLlm("google.gemini-3.8-flash", quick).call("Hello")),
    );
  },
);

test("A failed request does not leak a rejection past the timeout", async () => {
  const stray: unknown[] = [];
  const listen = (reason: unknown) => stray.push(reason);
  process.on("unhandledRejection", listen);
  try {
    const llm = useLlm("openai.gpt-6-astra", { timeout: 20 });
    await withWire([{ ...openAiReply(), delayMs: 60 }], () =>
      failureOf(() => llm.call("Hello")),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(stray, []);
  } finally {
    process.off("unhandledRejection", listen);
  }
});

// ------------------------------------------------------------ missing keys

for (const [name, key, llm] of [
  ["OpenAI", "OPENAI_API_KEY", () => useLlm("openai.gpt-6-astra", { openAiApiKey: "" })],
  ["xAI", "XAI_API_KEY", () => useLlm("xai.grok-4.7", { xAiApiKey: "" })],
  ["DeepSeek", "DEEPSEEK_API_KEY", () => useLlm("deepseek.flash", { deepseekApiKey: "" })],
] satisfies [string, string, () => BaseLlm][]) {
  test(`${name} says which key is missing before it sends anything`, async () => {
    await withWire([], async () => {
      const { code, category, message } = await failureOf(() =>
        llm().call("Hello"),
      );
      assert.equal(code, "configuration.missing_option");
      assert.equal(category, "configuration");
      assert.equal(message.includes(key), true, message);
    });
  });
}

for (const [vendor, secret, make] of [
  [
    "OpenAI",
    "sk-proj-Ab1_Cd2-Ef3_Gh4-Ij5_Kl6-Mn7_Op8",
    (key: string) => useLlm("openai.gpt-6-astra", { openAiApiKey: key }),
  ],
  [
    "xAI",
    "xai-Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8",
    (key: string) => useLlm("xai.grok-4.7", { xAiApiKey: key }),
  ],
] satisfies [string, string, (key: string) => BaseLlm][]) {
  test(
    `${vendor} project keys echoed in a sentence stay out of errors`,
    {
      todo: "redaction only knows sk- keys without hyphens or underscores, so sk-proj- and xai- keys echoed by a gateway reach message, context and logs",
    },
    async () => {
      const llm = make(secret);
      const echo = openAiError(401, `Incorrect API key provided: ${secret}.`);
      await withWire([{ status: 401, body: echo }], async () => {
        const { error } = await failureOf(() => llm.call("Hello"));
        assertNoSecrets(error, llm.getMetadata(), [secret]);
      });
    },
  );
}

test("A key passed as an option stays out of errors too", async () => {
  const secret = "sk-AbCdEfGhIjKlMnOpQrStUvWx";
  const llm = useLlm("openai.gpt-6-astra", { openAiApiKey: secret });
  await withWire(
    [{ status: 401, body: openAiError(401, `Incorrect API key: ${secret}`) }],
    async () => {
      const { error } = await failureOf(() => llm.call("Hello"));
      assertNoSecrets(error, llm.getMetadata(), [secret]);
    },
  );
});

test("A custom provider's key stays out of errors too", async () => {
  const secret = "acme-secret-abcdefghijklmnop";
  const llm = useLlmConfiguration(
    createOpenAiCompatibleConfiguration({
      key: "acme",
      provider: "acme",
      endpoint: "https://api.acme.test/v1/chat/completions",
      apiKeyMapping: ["acmeKey", ""],
    }),
  )({ model: "large", acmeKey: secret });
  await withWire(
    [
      {
        status: 401,
        body: openAiError(401, `Authorization: Bearer ${secret} is not valid`),
      },
    ],
    async () => {
      const { error } = await failureOf(() => llm.call("Hello"));
      assertNoSecrets(error, llm.getMetadata(), [secret]);
    },
  );
});

test("A password in the endpoint's URL stays out of errors too", async () => {
  // fetch refuses such a URL, and its own message repeats all of it.
  const llm = useLlmConfiguration(
    createOpenAiCompatibleConfiguration({
      key: "acme",
      provider: "acme",
      endpoint: "https://ama:hunter2-secret@api.acme.test/v1/chat/completions",
      apiKeyMapping: ["acmeKey", ""],
    }),
  )({ model: "large", acmeKey: "acme-key", numOfAttempts: 1 });
  await withWire([], async () => {
    const { error, message } = await failureOf(() => llm.call("Hello"));
    assert.equal(message.includes("api.acme.test"), true, message);
    assertNoSecrets(error, undefined, ["hunter2-secret"]);
  });
});

test("AWS keys passed as options stay out of errors too", async () => {
  const llm = useLlm("amazon:anthropic.chat.v1", {
    model: claudeOnBedrock,
    awsAccessKey: "AKIAOPTION1111111111",
    awsSecretKey: "option-secret-1111111111",
    numOfAttempts: 1,
  });
  await withWire(
    [{ status: 403, body: { message: "The security token is invalid." } }],
    async () => {
      const { error, code } = await failureOf(() => llm.call("Hello"));
      assert.equal(code, "llm.provider_auth_failed");
      assertNoSecrets(error, llm.getMetadata(), [
        "AKIAOPTION1111111111",
        "option-secret-1111111111",
      ]);
    },
  );
});

test("A failed executor keeps secrets out of its error and metadata", async () => {
  // A real Gemini key is 39 characters, longer than the placeholder one.
  const key = `AIza${"Sy0_a".repeat(7)}`;
  const llm = useLlm("google.gemini-3.8-flash", {
    geminiApiKey: key,
    numOfAttempts: 1,
  });
  const executor = createLlmExecutor({
    llm,
    prompt: createChatPrompt("Hello"),
  });
  await withWire(
    [
      {
        status: 400,
        body: {
          error: {
            code: 400,
            message: `API key not valid: ${key}`,
            status: "INVALID_ARGUMENT",
          },
        },
      },
    ],
    async () => {
      const { error } = await failureOf(() => executor.execute({}));
      assertNoSecrets(error, executor.getMetadata(), [key]);
    },
  );
});

// ------------------------------------------------ replies that are not right

/**
 * A 200 that isn't what the provider documents. llm-exe either reads what is
 * there or throws its own error. A bare TypeError tells the caller nothing.
 */
type OddReply = {
  name: string;
  reply: WireReply;
  /** What the good parts of the reply say, or "error" for a typed error. */
  expect: unknown[] | "error";
  todo?: string;
};

const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
const chat = (message: unknown, more: Record<string, unknown> = {}): WireReply => ({
  body: {
    id: "chatcmpl-1",
    created: 1760000000,
    model: "m",
    choices: [{ index: 0, message, finish_reason: "stop" }],
    usage,
    ...more,
  },
});
const goodCall = {
  id: "call_1",
  type: "function",
  function: { name: "lookup", arguments: '{"id":1}' },
};
const hi = { type: "text", text: "Hi" };
const lookup = {
  type: "function_use",
  name: "lookup",
  input: { id: 1 },
  functionId: "call_1",
};

const html: OddReply = {
  name: "a 200 HTML page",
  reply: {
    headers: { "content-type": "text/html" },
    body: "<html>Log in to the proxy</html>",
  },
  expect: "error",
};
const empty: OddReply = {
  name: "a 200 with an empty body",
  reply: { body: "" },
  expect: "error",
};
const nullBody: OddReply = {
  name: "a 200 with a null body",
  reply: { body: null },
  expect: "error",
};

const cutOff = "a body that can't be read is a bare SyntaxError or TypeError, without a code or a provider";
const cutJson: OddReply = {
  name: "a 200 whose JSON stops halfway",
  todo: cutOff,
  reply: {
    headers: { "content-type": "application/json" },
    body: '{"id":"chatcmpl-1","cho',
  },
  expect: "error",
};
const dropped: OddReply = {
  name: "a connection that drops during the reply",
  todo: cutOff,
  reply: { ...openAiReply(), dropped: true },
  expect: "error",
};

const badArguments = "arguments that aren't a JSON object become {}, so the tool runs with its defaults";
const callWith = (args: string): WireReply =>
  chat({ content: null, tool_calls: [{ ...goodCall, function: { name: "lookup", arguments: args } }] });

const openAiFamilyReplies: OddReply[] = [
    html,
    empty,
    nullBody,
    cutJson,
    dropped,
    { name: "a tool call whose arguments stop halfway", todo: badArguments, reply: callWith('{"id":1,"na'), expect: "error" },
    { name: "a tool call whose arguments are a list", todo: badArguments, reply: callWith("[1]"), expect: "error" },
    { name: "no usage", reply: chat({ content: "Hi" }, { usage: undefined }), expect: [hi] },
    { name: "null usage", reply: chat({ content: "Hi" }, { usage: null }), expect: [hi] },
    { name: "null token details", reply: chat({ content: "Hi" }, { usage: { ...usage, prompt_tokens_details: null } }), expect: [hi] },
    { name: "null tool_calls", reply: chat({ content: "Hi", tool_calls: null }), expect: [hi] },
    { name: "empty tool_calls", reply: chat({ content: "Hi", tool_calls: [] }), expect: [hi] },
    { name: "a null tool call among good ones", reply: chat({ content: null, tool_calls: [null, goodCall] }), expect: [lookup] },
    { name: "a tool call without a function", reply: chat({ content: null, tool_calls: [{ id: "x", type: "function" }, goodCall] }), expect: [lookup] },
    { name: "a tool call without arguments", reply: chat({ content: null, tool_calls: [{ ...goodCall, function: { name: "lookup" } }] }), expect: [{ ...lookup, input: {} }] },
    { name: "a tool call with empty arguments", reply: chat({ content: null, tool_calls: [{ ...goodCall, function: { name: "lookup", arguments: "" } }] }), expect: [{ ...lookup, input: {} }] },
    // Some servers send this for a tool without parameters: https://github.com/vllm-project/vllm/issues/43851
    { name: "a tool call whose arguments are the word null", reply: callWith("null"), expect: [{ ...lookup, input: {} }] },
    { name: "null content", reply: chat({ content: null }), expect: [] },
    { name: "a null message", reply: chat(null), expect: [] },
    { name: "a null choice", reply: chat({}, { choices: [null] }), expect: [] },
    { name: "empty choices", reply: chat({}, { choices: [] }), expect: "error" },
    { name: "null choices", reply: chat({}, { choices: null }), expect: "error" },
];

const claudeContent = (content: unknown, more: Record<string, unknown> = {}): WireReply => ({
  body: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    content,
    stop_reason: "end_turn",
    usage: { input_tokens: 3, output_tokens: 2 },
    ...more,
  },
});
const claudeText = { type: "text", text: "Hi" };

const oddReplies: Record<string, OddReply[]> = {
  OpenAI: openAiFamilyReplies,
  xAI: openAiFamilyReplies,
  DeepSeek: openAiFamilyReplies,
  Anthropic: [
    html,
    empty,
    nullBody,
    cutJson,
    dropped,
    { name: "no usage", reply: claudeContent([claudeText], { usage: undefined }), expect: [hi] },
    { name: "null usage", reply: claudeContent([claudeText], { usage: null }), expect: [hi] },
    { name: "null cache counters", reply: claudeContent([claudeText], { usage: { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: null, cache_creation_input_tokens: null, cache_creation: null } }), expect: [hi] },
    { name: "a null block among good ones", reply: claudeContent([null, claudeText]), expect: [hi] },
    { name: "an unknown block type", reply: claudeContent([{ type: "server_tool_use", id: "s", name: "web_search", input: {} }, claudeText]), expect: [hi] },
    { name: "a tool call without input", todo: "input is undefined, though its type says it is always an object", reply: claudeContent([{ type: "tool_use", id: "call_1", name: "lookup" }]), expect: [{ ...lookup, input: {} }] },
    { name: "empty content", reply: claudeContent([]), expect: [] },
    { name: "null content", reply: claudeContent(null), expect: "error" },
    { name: "missing content", reply: claudeContent(undefined), expect: "error" },
  ],
  Gemini: [
    html,
    empty,
    nullBody,
    cutJson,
    dropped,
    { name: "no usage", reply: { body: { candidates: [{ content: { parts: [{ text: "Hi" }] }, finishReason: "STOP" }] } }, expect: [hi] },
    { name: "a null part among good ones", reply: geminiReply([null, { text: "Hi" }]), expect: [hi] },
    { name: "an unknown part type", reply: geminiReply([{ executableCode: { language: "PYTHON", code: "1" } }, { text: "Hi" }]), expect: [hi] },
    { name: "empty parts", reply: geminiReply([]), expect: [] },
    { name: "no content", reply: { body: { candidates: [{ finishReason: "SAFETY", index: 0 }], usageMetadata: { promptTokenCount: 3, totalTokenCount: 3 } } }, expect: [] },
    { name: "a null candidate", reply: { body: { candidates: [null] } }, expect: [] },
    { name: "a blocked prompt", reply: { body: { promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 3, totalTokenCount: 3 } } }, expect: "error" },
  ],
  Ollama: [
    // Ollama's own format is text, so these reach its line parser.
    { name: html.name, reply: html.reply, expect: "error" },
    { name: empty.name, reply: empty.reply, expect: "error" },
    dropped,
    { name: "a 200 that holds a JSON error", todo: "throws TypeError: jsonl.trim is not a function", reply: { body: { error: "model not found" } }, expect: "error" },
    { name: "a whole reply sent as JSON", todo: "throws TypeError: jsonl.trim is not a function", reply: { ...ollamaReply([], { message: { role: "assistant", content: "Hi" } }), headers: { "content-type": "application/json; charset=utf-8" } }, expect: [hi] },
    { name: "blank lines between chunks", reply: { headers: { "content-type": "application/x-ndjson" }, body: `\n${String(ollamaReply().body).replaceAll("\n", "\n\n")}\n\n` }, expect: [hi] },
    { name: "a chunk without a message", reply: { headers: { "content-type": "application/x-ndjson" }, body: `{"model":"m","created_at":"t","done":false}\n${String(ollamaReply().body)}` }, expect: [hi] },
    { name: "a stream cut in the middle of a line", reply: { headers: { "content-type": "application/x-ndjson" }, body: String(ollamaReply().body).slice(0, -20) }, expect: "error" },
  ],
  "Bedrock Anthropic": [
    empty,
    cutJson,
    dropped,
    { name: "a null block among good ones", reply: claudeContent([null, claudeText]), expect: [hi] },
    { name: "null content", reply: claudeContent(null), expect: "error" },
  ],
  "Bedrock Meta": [
    empty,
    nullBody,
    cutJson,
    dropped,
    { name: "no token counts", reply: { body: { generation: "Hi", stop_reason: "stop" } }, expect: [hi] },
    { name: "null token counts", reply: { body: { generation: "Hi", stop_reason: "stop", prompt_token_count: null, generation_token_count: null } }, expect: [hi] },
  ],
};

for (const provider of providers) {
  for (const row of oddReplies[provider.name] ?? []) {
    test(`${provider.name} copes with ${row.name}`, { todo: row.todo ?? false }, async () => {
      const llm = provider.llm({ numOfAttempts: 1 });
      if (row.expect === "error") {
        await withWire([row.reply], () => failureOf(() => llm.call("Hello")));
        return;
      }
      const { output, result } = await exchange(llm, row.reply);
      // No text is either no block or an empty one.
      const content = output.content.filter(
        (item) => item.type !== "text" || Boolean(item.text),
      );
      assert.deepEqual(content, row.expect);
      const [first] = content;
      assert.equal(
        result.getResultText(),
        first?.type === "text" ? first.text : "",
      );
    });
  }
}

// ----------------------------------------------- usage is always numbers

for (const provider of providers) {
  const withoutUsage: Record<string, WireReply> = {
    OpenAI: chat({ content: "Hi" }, { usage: undefined }),
    xAI: chat({ content: "Hi" }, { usage: undefined }),
    DeepSeek: chat({ content: "Hi" }, { usage: undefined }),
    Anthropic: claudeContent([claudeText], { usage: undefined }),
    Gemini: { body: { candidates: [{ content: { parts: [{ text: "Hi" }] }, finishReason: "STOP" }] } },
    "Bedrock Anthropic": claudeContent([claudeText], { usage: undefined }),
    "Bedrock Meta": { body: { generation: "Hi", stop_reason: "stop" } },
    Ollama: ollamaReply(["Hi"], { prompt_eval_count: undefined, eval_count: undefined }),
  };
  const reply = withoutUsage[provider.name];
  if (reply === undefined) throw new Error(`No reply for ${provider.name}`);
  const undefinedToday = ["OpenAI", "xAI", "DeepSeek", "Gemini"];
  const todo = undefinedToday.includes(provider.name)
    ? "usage fields are undefined, though OutputUsage types them as number"
    : false;
  test(`${provider.name} reports usage as numbers when the reply has none`, { todo }, async () => {
    const { output } = await exchange(provider.llm(), reply);
    const { input_tokens, output_tokens, total_tokens } = output.usage;
    assert.deepEqual(
      { input_tokens, output_tokens, total_tokens },
      { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    );
  });
}

// --------------------------------------------------- refusals and truncation

const stops: [string, string, WireReply, string, string][] = [
  ["OpenAI", "a reply cut at the token limit", openAiReply({ role: "assistant", content: "Hal" }, "length"), "length", "Hal"],
  ["OpenAI", "a filtered reply", openAiReply({ role: "assistant", content: "" }, "content_filter"), "content_filter", ""],
  ["xAI", "a reply cut at the token limit", openAiReply({ role: "assistant", content: "Hal" }, "length"), "length", "Hal"],
  ["DeepSeek", "a reply cut by load", openAiReply({ role: "assistant", content: "Hal" }, "insufficient_system_resource"), "insufficient_system_resource", "Hal"],
  ["Anthropic", "a reply cut at the token limit", anthropicReply([{ type: "text", text: "Hal" }], "max_tokens"), "max_tokens", "Hal"],
  ["Anthropic", "a refusal", anthropicReply([], "refusal"), "refusal", ""],
  ["Gemini", "a reply cut at the token limit", geminiReply([{ text: "Hal" }], "MAX_TOKENS"), "max_tokens", "Hal"],
  ["Gemini", "a reply stopped for safety", geminiReply([], "SAFETY"), "safety", ""],
  ["Bedrock Anthropic", "a reply cut at the token limit", anthropicReply([{ type: "text", text: "Hal" }], "max_tokens"), "max_tokens", "Hal"],
  ["Bedrock Meta", "a reply cut at the token limit", llamaReply("Hal", "length"), "length", "Hal"],
  ["Ollama", "a reply cut at the token limit", ollamaReply(["Hal"], { done_reason: "length" }), "length", "Hal"],
];

for (const [name, what, reply, stopReason, text] of stops) {
  test(`${name} reports why it stopped on ${what}`, async () => {
    const provider = providers.find((candidate) => candidate.name === name);
    if (provider === undefined) return assert.fail(name);
    const { output, result } = await exchange(provider.llm(), reply);
    assert.equal(output.stopReason, stopReason);
    assert.equal(result.getResultText(), text);
  });
}

test(
  "OpenAI hands over the words of a refusal",
  { todo: "message.refusal is dropped, so a refusal looks like an empty answer" },
  async () => {
  const { result } = await exchange(
    useLlm("openai.gpt-6-astra"),
    openAiReply({
      role: "assistant",
      content: null,
      refusal: "I can't help with that.",
    }),
  );
  assert.equal(result.getResultText(), "I can't help with that.");
  },
);

// ------------------------------------------------------- one shared instance

test("One failing call leaves a parallel call on the same llm alone", async () => {
  const llm = useLlm("openai.gpt-6-astra", { numOfAttempts: 1 });
  const byMessage: Reply = (call) =>
    JSON.stringify(call.body).includes("fail me")
      ? { status: 400, body: openAiError(400, "Bad.") }
      : openAiReply({ role: "assistant", content: "fine" });
  await withWire([byMessage, byMessage, byMessage], async () => {
    const [first, second, third] = await Promise.all([
      llm.call("one").then((result) => result.getResultText()),
      thrownBy(() => llm.call("fail me")),
      llm.call("two").then((result) => result.getResultText()),
    ]);
    assert.equal(first, "fine");
    assert.equal(third, "fine");
    assert.equal(second instanceof Error, true);
  });
  const { metrics } = llm.getMetadata();
  assert.equal(metrics.total_calls, 3);
  assert.equal(metrics.total_call_success, 2);
  assert.equal(metrics.total_call_error, 1);
});
