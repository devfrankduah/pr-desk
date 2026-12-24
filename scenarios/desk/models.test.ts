import assert from "node:assert/strict";
import { test } from "node:test";
import { scripted } from "../../testing/wire.ts";
import type { WireReply } from "../../testing/wire.ts";
import { chooseModel, providers } from "../../src/desk/models.ts";
import type { Provider } from "../../src/desk/models.ts";
import { anthropicReply, geminiReply, ollamaReply, onWire, says } from "./support.ts";

const messages = [{ role: "user" as const, content: "Hello" }];
const text = { response_format: { type: "text" } };

type Sent = {
  url: string;
  headers: string[];
  /** The key it was sent, and only its own. */
  credentials: string[];
  body: unknown;
  reply: WireReply;
};
const bearer = ["authorization", "content-type"];

const defaults: Record<Provider, Sent> = {
  openai: {
    url: "https://api.openai.com/v1/chat/completions",
    headers: bearer,
    credentials: ["authorization: Bearer [OPENAI_API_KEY]"],
    body: { model: "gpt-6-luna", messages, max_completion_tokens: 300, reasoning_effort: "none", ...text },
    reply: says("Hi"),
  },
  anthropic: {
    url: "https://api.anthropic.com/v1/messages",
    headers: ["anthropic-version", "content-type", "x-api-key"],
    credentials: ["x-api-key: [ANTHROPIC_API_KEY]"],
    body: { model: "claude-haiku-5-5", messages, max_tokens: 300, thinking: { type: "disabled" } },
    reply: anthropicReply([{ type: "text", text: "Hi" }]),
  },
  google: {
    url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=[redacted]",
    headers: ["content-type"],
    // Its key goes in the URL.
    credentials: [],
    body: {
      model: "gemini-3.5-flash-lite",
      contents: [{ role: "user", parts: [{ text: "Hello" }] }],
      generationConfig: { maxOutputTokens: 300 },
    },
    reply: geminiReply("Hi"),
  },
  xai: {
    url: "https://api.x.ai/v1/chat/completions",
    headers: bearer,
    credentials: ["authorization: Bearer [XAI_API_KEY]"],
    body: { model: "grok-4.3", messages, max_tokens: 300, reasoning_effort: "minimal", ...text },
    reply: says("Hi"),
  },
  deepseek: {
    url: "https://api.deepseek.com/v1/chat/completions",
    headers: bearer,
    credentials: ["authorization: Bearer [DEEPSEEK_API_KEY]"],
    body: { model: "deepseek-flash", messages, max_tokens: 300, thinking: { type: "disabled" }, ...text },
    reply: says("Hi"),
  },
  ollama: {
    url: "http://localhost:11434/api/chat",
    headers: ["content-type"],
    credentials: [],
    body: { model: "llama3.2:3b", messages, options: { num_predict: 300 } },
    reply: ollamaReply(["H", "i"]),
  },
  local: {
    url: "http://localhost:11434/v1/chat/completions",
    headers: bearer,
    // A local server needs no key, so the bearer token is empty.
    credentials: ["authorization: Bearer"],
    body: { model: "llama3.2:3b", messages, max_tokens: 300, ...text },
    reply: says("Hi"),
  },
};

for (const provider of providers) {
  test(`sends ${provider} exactly the request its default model takes`, () => {
    const { url, headers, credentials, body, reply } = defaults[provider];
    return onWire(scripted([reply]), async ({ calls }) => {
      const result = await chooseModel(provider).llm.call(messages);
      assert.equal(result.getResultText(), "Hi");
      assert.deepEqual(calls, [
        { method: "POST", url, headerNames: headers, credentials, body },
      ]);
    });
  });
}

test("reads the same usage from every provider's own format", async () => {
  for (const provider of providers) {
    await onWire(scripted([defaults[provider].reply]), async () => {
      const { usage, stopReason } = (await chooseModel(provider).llm.call(messages)).getResult();
      // Anthropic reports 90 new and 10 cached. llm-exe adds them up.
      assert.deepEqual([usage.input_tokens, usage.output_tokens], [100, 20], provider);
      assert.ok(stopReason, provider);
    });
  }
});

test("takes any other model without the default model's options", () =>
  onWire(
    scripted([says("Hi"), anthropicReply([{ type: "text", text: "Hi" }])]),
    async ({ calls }) => {
      const other = chooseModel("openai/gpt-4o-mini", { maxTokens: 50 });
      const claude = chooseModel("anthropic/claude-opus-5-6");
      await other.llm.call(messages);
      await claude.llm.call(messages);
      assert.deepEqual(
        calls.map(({ body }) => body),
        [
          { model: "gpt-4o-mini", messages, max_tokens: 50, ...text },
          { model: "claude-opus-5-6", messages, max_tokens: 300 },
        ],
      );
      const { provider, model, price, maxTokens } = other;
      assert.deepEqual(
        { provider, model, price, maxTokens },
        // No price on file, so it is charged as an expensive one.
        { provider: "openai", model: "gpt-4o-mini", price: { input: 5, output: 25 }, maxTokens: 50 },
      );
    },
  ));

test("knows the default model by name, and that local models are free", () => {
  assert.deepEqual(chooseModel("openai/gpt-6-luna").price, { input: 0.1, output: 0.5 });
  assert.deepEqual(chooseModel("ollama/gemma3").price, { input: 0, output: 0 });
  // Local model names can contain slashes and colons.
  assert.equal(chooseModel("local/hf.co/org/model:Q4").model, "hf.co/org/model:Q4");
});

for (const [choice, message] of [
  ["gemini", 'Unknown provider "gemini". Use one of openai, anthropic, google, xai, deepseek, ollama, local'],
  ["", 'Unknown provider "". Use one of openai, anthropic, google, xai, deepseek, ollama, local'],
  ["openai/", 'Name a model after "openai/"'],
  ["constructor", 'Unknown provider "constructor". Use one of openai, anthropic, google, xai, deepseek, ollama, local'],
] as const) {
  test(`refuses the model choice "${choice}"`, () => {
    assert.throws(() => chooseModel(choice), { code: "desk.model_choice", message });
  });
}
