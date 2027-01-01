import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import {
  LLM_EXE_ERROR_SYMBOL,
  LlmExeError,
  createCallableExecutor,
  createChatPrompt,
  createCoreExecutor,
  createDialogue,
  createEmbedding,
  createLlmExecutor,
  createOpenAiCompatibleConfiguration,
  createParser,
  createPrompt,
  formatLlmExeErrorForLog,
  isLlmExeError,
  serializeLlmExeError,
  useExecutors,
  useLlm,
  useLlmConfiguration,
  utils,
} from "llm-exe";
import type { ErrorCodes } from "llm-exe";
import type { WireReply } from "../../testing/wire.ts";
import type { Reply } from "./_support.ts";
import {
  asRecord,
  capturedConsole,
  failureOf,
  openAiReply,
  thrownBy,
  withWire,
} from "./_support.ts";

type EsmLibrary = typeof import("llm-exe");
const commonJs: EsmLibrary = createRequire(import.meta.url)("llm-exe");

// ------------------------------------------------- one trigger for each code

const openAi = (options: Parameters<typeof useLlm<"openai.gpt-4.1">>[1] = {}) =>
  useLlm("openai.gpt-4.1", { numOfAttempts: 1, ...options });
const embedder = (dimensions?: number) =>
  createEmbedding("amazon:cohere.embedding.v1", {
    model: "cohere.embed-english-v3",
    numOfAttempts: 1,
    dimensions,
  });
const custom = (changes: { endpoint?: string; headers?: string }) =>
  useLlmConfiguration({
    ...createOpenAiCompatibleConfiguration({
      key: "acme",
      provider: "acme",
      endpoint: "https://api.acme.test/v1/chat/completions",
      apiKeyMapping: ["acmeApiKey", "ACME_API_KEY"],
    }),
    ...changes,
  })({ model: "acme-1", acmeApiKey: "k", numOfAttempts: 1 });
const status = (code: number): WireReply => ({
  status: code,
  body: { error: { message: "No." } },
});

type Trigger = {
  replies?: Reply[];
  run: () => unknown;
  todo?: string;
};

// A new code is allowed to be missing: the gate warns about it as a new name.
// One of these disappearing is an error.
const triggers: Partial<Record<ErrorCodes, Trigger | string>> = {
  "configuration.missing_provider": {
    // @ts-expect-error a provider is required
    run: () => useLlm(undefined),
  },
  "configuration.invalid_provider": {
    // @ts-expect-error not a provider key
    run: () => useLlm("acme.chat.v1", { model: "acme-1" }),
  },
  "configuration.missing_option": {
    run: () => openAi({ openAiApiKey: "" }).call("Hello"),
  },
  "configuration.missing_env":
    "Nothing raises it: a key missing from the environment is configuration.missing_option",
  "configuration.invalid_headers": {
    run: () => custom({ headers: "Authorization: Bearer" }).call("Hello"),
  },
  "configuration.incompatible_options": {
    // Anthropic allows no forced tool call while it is thinking.
    run: () =>
      useLlm("anthropic.claude-sonnet-4-5", { effort: "low" }).call("Hello", {
        functions: [{ name: "a", description: "a", parameters: {} }],
        functionCall: "any",
      }),
  },
  "llm.provider_invalid_request": {
    replies: [status(400)],
    run: () => openAi().call("Hello"),
  },
  "llm.provider_auth_failed": {
    replies: [status(401)],
    run: () => openAi().call("Hello"),
  },
  "llm.provider_rate_limited": {
    replies: [status(429)],
    run: () => openAi().call("Hello"),
  },
  "llm.provider_unavailable": {
    replies: [status(503)],
    run: () => openAi().call("Hello"),
  },
  "llm.provider_http_error": {
    replies: [status(418)],
    run: () => openAi().call("Hello"),
  },
  "llm.invalid_response_shape": {
    replies: [{ body: "<html>Sign in</html>" }],
    run: () => openAi().call("Hello"),
  },
  "llm.invalid_jsonl_response": {
    replies: [
      {
        headers: { "content-type": "application/x-ndjson" },
        body: '{"message":{"role":"assistant","content":"Hi"},"done":false}\n{"mess',
      },
    ],
    run: () => useLlm("ollama.qwen3", { numOfAttempts: 1 }).call("Hello"),
  },
  "embedding.missing_provider": {
    // @ts-expect-error a provider is required
    run: () => createEmbedding(undefined, {}),
  },
  "embedding.invalid_provider": {
    // @ts-expect-error not a provider key
    run: () => createEmbedding("acme.embedding.v1", {}),
  },
  "embedding.unsupported_dimensions": { run: () => embedder(256).call("Hi") },
  "embedding.unsupported_input": {
    run: () =>
      createEmbedding("openai.embedding.v1", { model: "m" }).call([
        { content: [{ type: "text", text: "Hi" }] },
      ]),
  },
  "embedding.invalid_response_shape": {
    replies: [{ body: { id: "emb-1" } }],
    run: () => embedder().call("Hi"),
  },
  "embedding.provider_invalid_request": {
    replies: [status(400)],
    run: () => embedder().call("Hi"),
  },
  "embedding.provider_auth_failed": {
    replies: [status(403)],
    run: () => embedder().call("Hi"),
  },
  "embedding.provider_rate_limited": {
    replies: [status(429)],
    run: () => embedder().call("Hi"),
  },
  "embedding.provider_unavailable": {
    replies: [status(500)],
    run: () => embedder().call("Hi"),
  },
  "embedding.provider_http_error": {
    replies: [status(418)],
    run: () => embedder().call("Hi"),
  },
  "prompt.missing_input": {
    // @ts-expect-error a prompt needs its values
    run: () => createPrompt<{ a: string }>("text", "{{a}}").format(),
  },
  "prompt.missing_template_variable": {
    run: () =>
      createPrompt<{ a?: string }>("text", "{{a}}", {
        validateInput: "strict",
      }).format({}),
  },
  "prompt.invalid_messages": {
    // Gemini can't fetch a web image.
    run: () =>
      useLlm("google.gemini-2.5-flash").call([
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: "https://example.com/a.png" },
            },
          ],
        },
      ]),
  },
  "parser.invalid_type": {
    // @ts-expect-error not a parser
    run: () => createParser("yaml"),
  },
  "parser.invalid_input": {
    // @ts-expect-error a parser reads text
    run: () => createParser("number").parse({}),
  },
  "parser.parse_failed": { run: () => createParser("number").parse("none") },
  "parser.schema_validation_failed": {
    run: () =>
      createParser("json", {
        validateSchema: true,
        schema: {
          type: "object",
          properties: { age: { type: "number" } },
          required: ["age"],
        },
      }).parse('{"name":"Ama"}'),
  },
  "executor.missing_prompt": {
    run: () =>
      createLlmExecutor({
        llm: useLlm("openai.chat-mock.v1"),
        // @ts-expect-error an executor needs a prompt
        prompt: undefined,
      }).execute({}),
  },
  "executor.invalid_input": {
    run: () =>
      createLlmExecutor({
        llm: useLlm("openai.chat-mock.v1"),
        prompt: createChatPrompt("Hi"),
        // @ts-expect-error input has to be an object
      }).execute(null),
  },
  "executor.hook_limit_reached": {
    run: () => {
      const executor = createCoreExecutor(() => 1);
      for (let index = 0; index <= 100; index += 1) {
        executor.on("onSuccess", () => {});
      }
    },
  },
  "executor.hook_failed":
    "Nothing raises it: a failing hook is recorded in metadata.hookErrors",
  "callable.invalid_handler": {
    run: () =>
      createCallableExecutor({ name: "a", description: "a", input: "{}" }),
  },
  "callable.handler_not_found": {
    run: () => useExecutors([]).callFunction("missing", "{}"),
    todo: "callFunction returns the message instead of throwing",
  },
  "callable.invalid_input":
    "Built inside callFunction, which returns its message for the model to read",
  "callable.validation_failed":
    "Built inside validateInput, which only passes its message on",
  "template.invalid_helper_arguments": {
    run: () =>
      createPrompt<{ a: string }>("text", "{{#if a a}}x{{/if}}").formatAsync({
        a: "x",
      }),
  },
  "state.invalid_arguments": {
    // @ts-expect-error a tool call is an object
    run: () => createDialogue("chat").setToolCallMessage(null),
  },
  "auth.aws_signing_input_missing": {
    run: async () => {
      const region = process.env.AWS_REGION;
      delete process.env.AWS_REGION;
      try {
        await useLlm("amazon:anthropic.chat.v1", {
          model: "anthropic.claude-haiku-4-5",
          awsRegion: "",
          numOfAttempts: 1,
        }).call("Hello");
      } finally {
        process.env.AWS_REGION = region;
      }
    },
  },
  "request.invalid_url": {
    run: () => custom({ endpoint: "not a url" }).call("Hello"),
  },
  "request.http_error": {
    // Reaches a caller as the cause of the provider error.
    replies: [status(500)],
    run: async () => {
      const { error } = await failureOf(() => openAi().call("Hello"));
      throw error.cause;
    },
  },
  "request.timeout": {
    replies: [{ ...openAiReply(), delayMs: 200 }],
    run: () => openAi({ timeout: 10 }).call("Hello"),
  },
  "internal.invariant_failed": {
    run: () => {
      // @ts-expect-error not an error code
      throw new LlmExeError("Oops", { code: "acme.unknown" });
    },
  },
  "unknown.unclassified":
    "Only a caller can raise it: new LlmExeError(message, { code })",
};

for (const [code, trigger] of Object.entries(triggers)) {
  if (typeof trigger === "string") continue;
  test(
    `${code} can be reached`,
    { todo: trigger.todo ?? false },
    async () => {
      await withWire(trigger.replies ?? [], async () => {
        const failure = await failureOf(trigger.run);
        assert.equal(failure.code, code);
        assert.equal(failure.category, code.split(".")[0]);
        assert.notEqual(failure.message, "");
        assert.equal(failure.error.name, "LlmExeError");
        assert.equal(failure.error instanceof LlmExeError, true);
        const json = asRecord(JSON.parse(JSON.stringify(failure.error)));
        assert.equal(json.code, code);
        assert.equal(json.category, failure.category);
        assert.equal(json.message, failure.message);
      });
    },
  );
}

const isCode = (code: string): code is ErrorCodes => code in triggers;
for (const code of Object.keys(triggers).filter(isCode)) {
  if (code === "internal.invariant_failed") continue;
  test(`An app can raise ${code} itself`, () => {
    const cause = new Error("root");
    const error = new LlmExeError("Oops", { code, cause });
    assert.equal(error.code, code);
    assert.equal(error.category, code.split(".")[0]);
    assert.equal(error.message, "Oops");
    assert.equal(error.cause, cause);
    assert.equal(error.context, undefined);
  });
}

// -------------------------------------------------------------- error class

const parseFailed = (cause?: unknown) =>
  new LlmExeError("No number found", {
    code: "parser.parse_failed",
    context: { parser: "number" },
    cause,
  });

test("An LlmExeError is an Error with marks a consumer can check", () => {
  const error = parseFailed();
  assert.equal(error instanceof Error, true);
  assert.equal(error.name, "LlmExeError");
  assert.equal(error.isLlmExeError, true);
  assert.equal(error[LLM_EXE_ERROR_SYMBOL], true);
  assert.equal(error.cause, undefined);
  assert.match(error.stack ?? "", /errors\.test\.ts/);
  assert.equal(String(error), "LlmExeError: No number found");
});

test("An unknown code becomes an invariant failure that names it", async () => {
  const { context } = await failureOf(() => {
    // @ts-expect-error not an error code
    throw new LlmExeError("Oops", { code: "acme.unknown" });
  });
  assert.deepEqual(context, {
    invariant: "invalid_error_code",
    received: "acme.unknown",
  });
});

test("isLlmExeError narrows by one code or a list", () => {
  const error = parseFailed();
  assert.equal(isLlmExeError(error), true);
  assert.equal(isLlmExeError(error, "parser.parse_failed"), true);
  assert.equal(isLlmExeError(error, "parser.invalid_input"), false);
  assert.equal(
    isLlmExeError(error, ["parser.invalid_input", "parser.parse_failed"]),
    true,
  );
  assert.equal(isLlmExeError(error, ["parser.invalid_input"]), false);
  assert.equal(isLlmExeError(error, []), false);
});

// Every object has these, so looking one up in a list of providers finds something.
for (const name of ["constructor", "toString"]) {
  test(
    `${name} is not a provider`,
    { todo: "throws TypeError: Cannot convert undefined or null to object" },
    async () => {
      // @ts-expect-error not a provider key
      const chat = await failureOf(() => useLlm(name));
      assert.equal(chat.code, "configuration.invalid_provider");
      // @ts-expect-error not a provider key
      const embedding = await failureOf(() => createEmbedding(name, {}));
      assert.equal(embedding.code, "embedding.invalid_provider");
    },
  );
}

for (const [label, value] of [
  ["an Error", new Error("x")],
  ["an Error with a code", Object.assign(new Error("x"), { code: "parser.parse_failed" })],
  ["null", null],
  ["undefined", undefined],
  ["text", "parser.parse_failed"],
  ["a plain object", { code: "parser.parse_failed" }],
] as const) {
  test(`isLlmExeError says no to ${label}`, () => {
    assert.equal(isLlmExeError(value), false);
    assert.equal(isLlmExeError(value, "parser.parse_failed"), false);
  });
}

test("utils exports the same error tools", () => {
  assert.equal(utils.LlmExeError, LlmExeError);
  assert.equal(utils.isLlmExeError, isLlmExeError);
  assert.equal(utils.LLM_EXE_ERROR_SYMBOL, LLM_EXE_ERROR_SYMBOL);
});

// --------------------------------------------------- both builds in one app

const esm: EsmLibrary = await import("llm-exe");
for (const [label, thrower, checker] of [
  ["CommonJS error, ESM check", commonJs, esm],
  ["ESM error, CommonJS check", esm, commonJs],
] satisfies [string, EsmLibrary, EsmLibrary][]) {
  test(`The two builds recognize each other: ${label}`, async () => {
    const error = await thrownBy(() =>
      thrower.createParser("number").parse("none"),
    );
    assert.equal(checker.isLlmExeError(error, "parser.parse_failed"), true);
    assert.equal(
      checker.formatLlmExeErrorForLog(error),
      thrower.formatLlmExeErrorForLog(error),
    );
    assert.deepEqual(
      checker.serializeLlmExeError(error),
      thrower.serializeLlmExeError(error),
    );
  });
}

test("The CommonJS build has the same exports", () => {
  const names = (library: object) =>
    Object.keys(library)
      .filter((name) => name !== "default" && name !== "module.exports")
      .sort();
  assert.deepEqual(names(commonJs), names(esm));
  assert.deepEqual(names(commonJs.utils), names(esm.utils));
  assert.deepEqual(names(commonJs.guards), names(esm.guards));
  assert.equal(commonJs.LLM_EXE_ERROR_SYMBOL, LLM_EXE_ERROR_SYMBOL);
});

// ------------------------------------------------------------ serialization

test("toJSON and serializeLlmExeError agree", () => {
  const error = parseFailed(new RangeError("too big"));
  const expected = {
    name: "LlmExeError",
    message: "No number found",
    category: "parser",
    code: "parser.parse_failed",
    context: { parser: "number" },
    cause: { name: "RangeError", message: "too big" },
  };
  assert.deepEqual(error.toJSON(), expected);
  assert.deepEqual(serializeLlmExeError(error), expected);
  assert.deepEqual(JSON.parse(JSON.stringify(error)), expected);
});

test("A stack is included only on request", () => {
  const error = parseFailed(new RangeError("too big"));
  const withStack = asRecord(
    serializeLlmExeError(error, { includeStack: true }),
  );
  assert.equal(withStack.stack, error.stack);
  assert.equal("stack" in asRecord(serializeLlmExeError(error)), false);
  assert.equal(
    "stack" in
      asRecord(serializeLlmExeError(error, { includeStack: false })),
    false,
  );
});

const chainOf = (length: number): Error => {
  let error = new Error(`cause ${length}`);
  for (let depth = length - 1; depth >= 1; depth -= 1) {
    error = new Error(`cause ${depth}`, { cause: error });
  }
  return error;
};
const messagesOf = (value: unknown): unknown[] => {
  if (typeof value !== "object" || value === null) return [];
  const record = asRecord(value);
  return record.truncated === true
    ? ["truncated"]
    : [record.message, ...messagesOf(record.cause)];
};

test("Four causes are kept and a fifth is cut", () => {
  const four = ["cause 1", "cause 2", "cause 3", "cause 4"];
  assert.deepEqual(messagesOf(serializeLlmExeError(parseFailed(chainOf(4)))), [
    "No number found",
    ...four,
  ]);
  assert.deepEqual(messagesOf(serializeLlmExeError(parseFailed(chainOf(5)))), [
    "No number found",
    ...four,
    "truncated",
  ]);
  assert.deepEqual(messagesOf(serializeLlmExeError(chainOf(6))), [
    "cause 1",
    "cause 2",
    "cause 3",
    "cause 4",
    "cause 5",
    "truncated",
  ]);
});

test("A cause that points back is marked, not followed", () => {
  const first = new Error("first");
  const second = new Error("second", { cause: first });
  first.cause = second;
  assert.deepEqual(serializeLlmExeError(first), {
    name: "Error",
    message: "first",
    cause: { name: "Error", message: "second", cause: "[Circular]" },
  });
});

function namedHandler() {}
const loop: Record<string, unknown> = { a: 1 };
loop.self = loop;
const shared = { id: 7 };
const contextValues: [string, unknown, unknown][] = [
  ["a BigInt", 12n, "12"],
  ["a Date", new Date(0), "1970-01-01T00:00:00.000Z"],
  ["an invalid Date", new Date("nope"), null],
  ["a Map", new Map([["a", 1]]), "[object Map]"],
  ["a Set", new Set([1]), "[object Set]"],
  ["a function", namedHandler, "[Function namedHandler]"],
  ["a symbol", Symbol("s"), "Symbol(s)"],
  ["NaN", Number.NaN, null],
  ["Infinity", Number.POSITIVE_INFINITY, null],
  ["null", null, null],
  ["a loop", loop, { a: 1, self: "[Circular]" }],
  ["the same object twice", [shared, shared], [{ id: 7 }, { id: 7 }]],
  ["nested lists", [[1], { a: [2] }], [[1], { a: [2] }]],
];
for (const [label, value, expected] of contextValues) {
  test(`${label} in the context stays JSON-safe`, () => {
    const error = new LlmExeError("Oops", {
      code: "parser.parse_failed",
      context: { received: value },
    });
    const payload = serializeLlmExeError(error);
    assert.deepEqual(asRecord(payload).context, { received: expected });
    assert.deepEqual(JSON.parse(JSON.stringify(error)), payload);
  });
}

const anyThrown: [string, unknown, unknown][] = [
  ["an Error", new TypeError("Bad"), { name: "TypeError", message: "Bad" }],
  ["text", "Bad", "Bad"],
  ["a number", 7, 7],
  ["null", null, null],
  ["undefined", undefined, null],
  ["a plain object", { status: 1, when: new Date(0) }, { status: 1, when: "1970-01-01T00:00:00.000Z" }],
  [
    "a Response",
    new Response("No", { status: 404, statusText: "Not Found" }),
    { name: "Response", status: 404, statusText: "Not Found", url: "" },
  ],
];
for (const [label, thrown, expected] of anyThrown) {
  test(`serializeLlmExeError accepts ${label}`, () => {
    assert.deepEqual(serializeLlmExeError(thrown), expected);
  });
}

// ----------------------------------------------------------------- log form

test("The log form is one line for the error and one for each cause", () => {
  assert.equal(
    formatLlmExeErrorForLog(parseFailed(new Error("Unexpected token"))),
    "LlmExeError [parser.parse_failed]: No number found\nCaused by: Error: Unexpected token",
  );
  assert.equal(
    formatLlmExeErrorForLog(new TypeError("Bad")),
    "TypeError: Bad",
  );
  assert.equal(
    formatLlmExeErrorForLog({ name: "Odd", category: "parser", message: "x" }),
    "Odd [parser]: x",
  );
});

test("The log form stops after five causes", () => {
  assert.deepEqual(
    formatLlmExeErrorForLog(parseFailed(chainOf(7))).split("\n"),
    [
      "LlmExeError [parser.parse_failed]: No number found",
      "Caused by: Error: cause 1",
      "Caused by: Error: cause 2",
      "Caused by: Error: cause 3",
      "Caused by: Error: cause 4",
      "Caused by: Error: cause 5",
    ],
  );
});

test("The log form never throws", () => {
  const first = new Error("first");
  first.cause = first;
  for (const value of [
    null,
    undefined,
    "text",
    7,
    12n,
    Symbol("s"),
    {},
    [],
    namedHandler,
    first,
    Object.create(null),
  ]) {
    assert.equal(typeof formatLlmExeErrorForLog(value), "string");
  }
});

test("console.error prints the code and the cause", async () => {
  const { lines } = await capturedConsole("error", () =>
    console.error(parseFailed(new Error("Unexpected token"))),
  );
  assert.match(lines.join("\n"), /parser\.parse_failed/);
  assert.match(lines.join("\n"), /No number found/);
});
