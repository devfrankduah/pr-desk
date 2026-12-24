// What llm-exe tells you when something is off: warnings, debug output and
// error text. All of it ends up in logs, so none of it may carry a secret.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createChatPrompt,
  createCoreExecutor,
  useLlm,
} from "llm-exe";
import type { BaseLlm } from "llm-exe";
import { scripted } from "../../testing/wire.ts";
import type { WireReply } from "../../testing/wire.ts";
import {
  anthropicReply,
  assertNoSecrets,
  capturedConsole,
  environmentSecrets,
  exchange,
  failureOf,
  geminiReply,
  openAiReply,
  withWire,
} from "./_support.ts";

/** Debug output is read from the environment on every call. */
async function whileDebugging<T>(run: () => Promise<T> | T) {
  const before = process.env.LLM_EXE_DEBUG;
  process.env.LLM_EXE_DEBUG = "true";
  try {
    return await capturedConsole("debug", run);
  } finally {
    if (before === undefined) delete process.env.LLM_EXE_DEBUG;
    else process.env.LLM_EXE_DEBUG = before;
  }
}

// ------------------------------------------------------------ debug output

const providers: [name: string, llm: () => BaseLlm, reply: WireReply][] = [
  ["OpenAI", () => useLlm("openai.gpt-6-luna"), openAiReply()],
  ["Anthropic", () => useLlm("anthropic.claude-haiku-5-5"), anthropicReply()],
  ["Gemini", () => useLlm("google.gemini-3.5-flash-lite"), geminiReply()],
  ["xAI", () => useLlm("xai.grok-4.3"), openAiReply()],
  ["DeepSeek", () => useLlm("deepseek.flash"), openAiReply()],
  [
    "Bedrock",
    () => useLlm("amazon:anthropic.chat.v1", { model: "anthropic.claude-haiku-5-5" }),
    anthropicReply(),
  ],
];

for (const [name, llm, reply] of providers) {
  test(`Debug mode shows the ${name} request without its key`, async () => {
    const { lines } = await whileDebugging(() => exchange(llm(), reply, "Hello there"));
    const printed = lines.join("\n");
    assert.match(printed, /https:\/\//);
    assert.match(printed, /Hello there/);
    const leaked = environmentSecrets().filter((secret) => printed.includes(secret));
    assert.deepEqual(leaked, []);
  });
}

test("Nothing is printed unless debug mode is on", async () => {
  const { lines } = await capturedConsole("debug", () =>
    exchange(useLlm("openai.gpt-6-luna"), openAiReply()),
  );
  assert.deepEqual(lines, []);
});

for (const [name, history] of [
  ["text", "Hi"],
  ["an object", { role: "user", content: "Hi" }],
  ["a number", 7],
] as const) {
  for (const method of ["format", "formatAsync"] as const) {
    test(`Debug mode says when ${method} skips a chat history that is ${name}`, async () => {
      const prompt = createChatPrompt<{ history: unknown }>("Be brief.");
      prompt.addChatHistoryPlaceholder("history");
      const { value, lines } = await whileDebugging(() => prompt[method]({ history }));
      assert.deepEqual(value, [{ role: "system", content: "Be brief." }]);
      assert.equal(lines.length, 1);
      assert.match(lines[0] ?? "", /history/);
      assert.match(lines[0] ?? "", /array/);
    });
  }
}

test("Debug mode is quiet about a chat history that is missing or empty", async () => {
  const prompt = createChatPrompt<{ history?: unknown }>("Be brief.");
  prompt.addChatHistoryPlaceholder("history");
  const { lines } = await whileDebugging(async () => {
    prompt.format({});
    prompt.format({ history: [] });
    await prompt.formatAsync({});
    await prompt.formatAsync({ history: [] });
  });
  assert.deepEqual(lines, []);
});

// ------------------------------------------------- secrets in provider errors

// No known key shape, so only the name next to it gives it away.
const plainSecret = "correct-horse-battery";

for (const header of ["authorization", "x-api-key", "x-amz-security-token", "cookie", "api_key"]) {
  for (const [shape, body] of [
    ["JSON text", JSON.stringify({ sent: { [header]: plainSecret } })],
    ["indented JSON text", JSON.stringify({ sent: { [header]: plainSecret } }, null, 2)],
    ["a header line", `Bad request\n${header}: ${plainSecret}\nhost: api.test`],
    ["an object", { error: { message: "Bad request", sent: { [header]: plainSecret } } }],
  ] as const) {
    test(`A gateway echoing ${header} as ${shape} leaks nothing`, async () => {
      const llm = useLlm("openai.gpt-6-luna");
      await withWire([{ status: 400, body }], async () => {
        const { error } = await failureOf(() => llm.call("Hello"));
        assertNoSecrets(error, llm.getMetadata(), [plainSecret]);
      });
    });
  }
}

test(
  "A gateway echoing a header as JSON inside its JSON leaks nothing",
  {
    todo: "providerErrorRaw is searched for \"x-api-key\" but the nested quotes are escaped, so the key stays in the error's context",
  },
  async () => {
    const message = JSON.stringify({ "x-api-key": plainSecret });
    const llm = useLlm("openai.gpt-6-luna");
    await withWire([{ status: 400, body: { error: { message } } }], async () => {
      const { error } = await failureOf(() => llm.call("Hello"));
      assertNoSecrets(error, llm.getMetadata(), [plainSecret]);
    });
  },
);

/**
 * Long error text gets cut. When the cut lands inside a key, what is left no
 * longer looks like one, so hiding has to happen first. A run of keys at three
 * offsets puts one under the cut wherever the limit is.
 */
const longKey = "sk-AbCdEfGhIjKlMnOpQrStUvWx";
const mostOfIt = longKey.slice(0, 12);

for (const offset of [0, 9, 18]) {
  const keys = " ".repeat(offset) + `${longKey} `.repeat(700);
  for (const [shape, body] of [
    ["text", keys],
    ["a message", { error: { message: keys } }],
    ["a detail", { error: { message: "Bad request", detail: keys } }],
  ] as const) {
    test(`Cutting long ${shape} at offset ${offset} never exposes part of a key`, async () => {
      const llm = useLlm("openai.gpt-6-luna");
      await withWire([{ status: 400, body }], async () => {
        const { error } = await failureOf(() => llm.call("Hello"));
        assertNoSecrets(error, llm.getMetadata(), [mostOfIt]);
      });
    });
  }
}

// ------------------------------------------------------------------- advice

test("The hook limit gives advice that works", async () => {
  const executor = createCoreExecutor(() => 1);
  const { message } = await failureOf(() => {
    for (let index = 0; index <= 100; index += 1) executor.on("onSuccess", () => {});
  });
  // The limit is fixed, so raising it is not an option anyone has.
  assert.doesNotMatch(message, /increas|rais/i);
  assert.match(message, /clearHooks\(\)/);
  executor.clearHooks("onSuccess");
  executor.on("onSuccess", () => {});
  assert.equal(executor.getHookCount("onSuccess"), 1);
});

// ------------------------------------------------------------ missing dates

for (const [name, created_at] of [
  ["no date", undefined],
  ["an unreadable date", "yesterday"],
  ["an empty date", ""],
] as const) {
  test(`An Ollama reply with ${name} still gets a usable id and time`, async () => {
    const before = Date.now();
    const { output } = await exchange(
      useLlm("ollama.llama3.2"),
      { body: JSON.stringify({ model: "llama3.2", created_at, message: { role: "assistant", content: "Hi" }, done: true }) },
    );
    assert.equal(output.created >= before && output.created <= Date.now(), true, String(output.created));
    assert.doesNotMatch(output.id, /undefined|NaN|Invalid|yesterday/);
    assert.match(output.id, /^llama3\.2\..+/);
  });
}

// ---------------------------------------------- requests a model will refuse

const bedrockClaude = (model: string) => () => useLlm("amazon:anthropic.chat.v1", { model });
const startedReply = [
  { role: "user" as const, content: "Name a color" },
  { role: "assistant" as const, content: "The color is" },
];

for (const [name, llm, warns] of [
  ["Opus 5", () => useLlm("anthropic.claude-opus-5"), true],
  ["Haiku 5.5", () => useLlm("anthropic.claude-haiku-5-5"), true],
  ["Opus 4.7 on Bedrock", bedrockClaude("anthropic.claude-opus-4-7-v1:0"), true],
  ["Opus 4.7 on Bedrock in a region", bedrockClaude("us.anthropic.claude-opus-4-7-v1:0"), true],
  ["Haiku 4.5, which allows it", () => useLlm("anthropic.claude-haiku-4-5"), false],
  ["Haiku 4.5 on Bedrock, which allows it", bedrockClaude("us.anthropic.claude-haiku-4-5-v1:0"), false],
] satisfies [string, () => BaseLlm, boolean][]) {
  test(`${warns ? "Warns" : "Says nothing"} about starting the reply for ${name}`, async () => {
    const { lines } = await capturedConsole("warn", () =>
      exchange(llm(), anthropicReply(), startedReply),
    );
    assert.equal(lines.length, warns ? 1 : 0, lines.join("\n"));
    if (warns) assert.match(lines[0] ?? "", /does not support assistant message prefills/);
  });
}

for (const [name, llm] of [
  ...providers,
  ["Ollama", () => useLlm("ollama.llama3.2")],
] as [string, () => BaseLlm][]) {
  test(`An empty conversation fails cleanly on ${name}`, async () => {
    const wire = scripted([{ status: 400, body: { error: { message: "No messages" } } }]);
    try {
      // Refused by llm-exe or by the provider, but never a crash inside.
      const { code } = await failureOf(() => llm().call([]));
      assert.match(code, /^(prompt\.invalid_messages|llm\.provider_invalid_request)$/);
    } finally {
      wire.restore();
    }
  });
}
