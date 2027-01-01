import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import {
  createDialogue,
  createOpenAiCompatibleConfiguration,
  useLlm,
  useLlmConfiguration,
} from "llm-exe";
import type { BaseLlm, IChatMessages, UseLlmKey } from "llm-exe";
import {
  anthropicReply,
  asRecord,
  capturedConsole,
  capturedWarnings,
  exchange,
  failureOf,
  geminiReply,
  llamaReply,
  ollamaReply,
  openAiReply,
  withWire,
  withoutCreated,
} from "./_support.ts";
import type { CallOptions, Output } from "./_support.ts";
import type { WireReply } from "../../testing/wire.ts";

const openAiUrl = "https://api.openai.com/v1/chat/completions";
const anthropicUrl = "https://api.anthropic.com/v1/messages";
const xAiUrl = "https://api.x.ai/v1/chat/completions";
const deepseekUrl = "https://api.deepseek.com/v1/chat/completions";
const ollamaUrl = "http://localhost:11434/api/chat";
const geminiUrl = (model: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=[redacted]`;
const bedrockUrl = (model: string, region = "us-west-2") =>
  `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(model)}/invoke`;

const claudeOnBedrock = "us.anthropic.claude-sonnet-4-v2:0";
const llamaOnBedrock = "us.meta.llama3-8b-instruct-v1:0";
const hello = [{ role: "user", content: "Hello" }];

// ---------------------------------------------------------------- shorthands

const shorthands = {
  "openai.gpt-6": "gpt-6-astra",
  "openai.gpt-6-astra": "gpt-6-astra",
  "openai.gpt-6.1-sol": "gpt-6.1-sol",
  "openai.gpt-6-luna": "gpt-6-luna",
  "openai.gpt-5.6": "gpt-5.6-sol",
  "openai.gpt-5.6-terra": "gpt-5.6-terra",
  "openai.gpt-5.6-luna": "gpt-5.6-luna",
  "openai.gpt-5.5": "gpt-5.5",
  "openai.gpt-5.4": "gpt-5.4",
  "openai.gpt-5.4-mini": "gpt-5.4-mini",
  "openai.gpt-5.2": "gpt-5.2",
  "openai.gpt-5-mini": "gpt-5-mini",
  "openai.gpt-5-nano": "gpt-5-nano",
  "openai.gpt-4.1": "gpt-4.1",
  "openai.gpt-4.1-mini": "gpt-4.1-mini",
  "openai.gpt-4o": "gpt-4o",
  "openai.gpt-4o-mini": "gpt-4o-mini",
  "openai.o3": "o3",
  "openai.o4-mini": "o4-mini",
  "anthropic.claude-fable-5-2": "claude-fable-5-2",
  "anthropic.claude-fable-5-1": "claude-fable-5-1",
  "anthropic.claude-fable-5": "claude-fable-5",
  "anthropic.claude-opus-5-5": "claude-opus-5-5",
  "anthropic.claude-sonnet-5-5": "claude-sonnet-5-5",
  "anthropic.claude-haiku-5-5": "claude-haiku-5-5",
  "anthropic.claude-opus-5": "claude-opus-5",
  "anthropic.claude-opus-4-8": "claude-opus-4-8",
  "anthropic.claude-sonnet-5": "claude-sonnet-5",
  "anthropic.claude-opus-4-7": "claude-opus-4-7",
  "anthropic.claude-sonnet-4-6": "claude-sonnet-4-6",
  "anthropic.claude-opus-4-6": "claude-opus-4-6",
  "anthropic.claude-opus-4-5": "claude-opus-4-5",
  "anthropic.claude-sonnet-4-5": "claude-sonnet-4-5",
  "anthropic.claude-haiku-4-5": "claude-haiku-4-5",
  "anthropic.claude-3-7-sonnet": "claude-3-7-sonnet-20250219",
  "anthropic.claude-3-5-sonnet": "claude-3-5-sonnet-latest",
  "anthropic.claude-3-5-haiku": "claude-3-5-haiku-latest",
  "anthropic.claude-3-opus": "claude-3-opus-20240229",
  "google.gemini-3.8-flash": "gemini-3.8-flash",
  "google.gemini-3.7-flash": "gemini-3.7-flash",
  "google.gemini-3.6-flash": "gemini-3.6-flash",
  "google.gemini-3.5-flash": "gemini-3.5-flash",
  "google.gemini-3.5-flash-lite": "gemini-3.5-flash-lite",
  "google.gemini-3.1-flash-lite": "gemini-3.1-flash-lite",
  "google.gemini-2.5-flash": "gemini-2.5-flash",
  "google.gemini-2.5-flash-lite": "gemini-2.5-flash-lite",
  "google.gemini-2.5-pro": "gemini-2.5-pro",
  "google.gemini-2.0-flash": "gemini-2.0-flash",
  "google.gemini-2.0-flash-lite": "gemini-2.0-flash-lite",
  "google.gemini-1.5-pro": "gemini-1.5-pro",
  "xai.grok-4.7": "grok-4.7",
  "xai.grok-4.6": "grok-4.6",
  "xai.grok-4.5": "grok-4.5",
  "xai.grok-4.3": "grok-4.3",
  "xai.grok-4.20": "grok-4.20-0309-non-reasoning",
  "xai.grok-4.20-reasoning": "grok-4.20-0309-reasoning",
  "xai.grok-4-1-fast": "grok-4-1-fast-non-reasoning",
  "xai.grok-4-fast": "grok-4-fast-non-reasoning",
  "xai.grok-4": "grok-4",
  "xai.grok-3": "grok-3",
  "xai.grok-3-mini": "grok-3-mini",
  "xai.grok-2": "grok-2-latest",
  "deepseek.flash": "deepseek-flash",
  "deepseek.v4-pro": "deepseek-v4-pro",
  "deepseek.v4-flash": "deepseek-v4-flash",
  "deepseek.chat": "deepseek-chat",
  "ollama.deepseek-r1": "deepseek-r1",
  "ollama.llama3.3": "llama3.3",
  "ollama.llama3.2": "llama3.2",
  "ollama.llama3.1": "llama3.1",
  "ollama.qwq": "qwq",
  "ollama.gemma3": "gemma3",
  "ollama.gemma4": "gemma4",
  "ollama.mistral": "mistral",
  "ollama.qwen2.5": "qwen2.5",
  "ollama.qwen3": "qwen3",
  "ollama.qwen3.5": "qwen3.5",
  "ollama.gpt-oss": "gpt-oss",
  "ollama.glm-5.3": "glm-5.3:cloud",
  "ollama.glm-5.3-flash": "glm-5.3-flash:cloud",
} satisfies Partial<Record<UseLlmKey, string>>;

type Shorthand = keyof typeof shorthands;

const shorthandFamilies: Record<
  string,
  { url: (model: string) => string; auth: string[]; reply: WireReply }
> = {
  openai: { url: () => openAiUrl, auth: ["authorization"], reply: openAiReply() },
  xai: { url: () => xAiUrl, auth: ["authorization"], reply: openAiReply() },
  deepseek: {
    url: () => deepseekUrl,
    auth: ["authorization"],
    reply: openAiReply(),
  },
  anthropic: {
    url: () => anthropicUrl,
    auth: ["anthropic-version", "x-api-key"],
    reply: anthropicReply(),
  },
  google: { url: geminiUrl, auth: [], reply: geminiReply() },
  ollama: { url: () => ollamaUrl, auth: [], reply: ollamaReply() },
};

/** Dropping one of these warnings is a bug. Adding another is not. */
const deprecated: Shorthand[] = [
  "openai.gpt-4.1",
  "openai.gpt-4.1-mini",
  "openai.gpt-4o",
  "openai.gpt-4o-mini",
  "openai.gpt-5-mini",
  "openai.gpt-5-nano",
  "openai.o3",
  "openai.o4-mini",
  "anthropic.claude-opus-4-5",
  "anthropic.claude-sonnet-4-5",
  "anthropic.claude-opus-4-6",
  "anthropic.claude-3-7-sonnet",
  "anthropic.claude-3-5-sonnet",
  "anthropic.claude-3-5-haiku",
  "anthropic.claude-3-opus",
  "google.gemini-2.5-flash",
  "google.gemini-2.5-pro",
  "google.gemini-2.0-flash",
  "google.gemini-2.0-flash-lite",
  "google.gemini-1.5-pro",
  "xai.grok-3",
  "xai.grok-4-fast",
  "xai.grok-4-1-fast",
  "xai.grok-2",
  "xai.grok-3-mini",
  "xai.grok-4",
  "deepseek.chat",
  "deepseek.v4-flash",
];

// https://platform.claude.com/docs/en/about-claude/model-deprecations
const notAnnounced: Partial<Record<Shorthand, string>> = {
  "anthropic.claude-opus-4-5": "it retires on January 22, 2027, and nothing warns about it",
};

// These run first, because a shorthand warns only once per process.
for (const shorthand of deprecated) {
  test(`${shorthand} announces its deprecation once`, { todo: notAnnounced[shorthand] ?? false }, async () => {
    const [vendor = ""] = shorthand.split(".");
    const reply = shorthandFamilies[vendor]?.reply ?? openAiReply();
    const llm = useLlm(shorthand);
    llm.withTraceId("trace-1");
    const first = await capturedWarnings(() => exchange(llm, reply));
    assert.deepEqual(
      first.warnings.map(({ name }) => name),
      ["DeprecationWarning"],
    );
    assert.equal(first.warnings[0]?.message.includes(shorthand), true);
    const warning = asRecord({ ...first.warnings[0] });
    assert.equal(warning.code, "LLM_EXE_DEPRECATED");
    const detail = asRecord(JSON.parse(String(warning.detail)));
    assert.equal(detail.shorthand, shorthand);
    assert.equal(detail.model, shorthands[shorthand]);
    assert.equal(detail.provider, `${vendor}.chat`);
    assert.equal(detail.traceId, "trace-1");
    const second = await capturedWarnings(() => exchange(llm, reply));
    assert.deepEqual(second.warnings, []);
  });
}

test("A current shorthand is not announced as deprecated", async () => {
  const { warnings } = await capturedWarnings(() =>
    exchange(useLlm("openai.gpt-6-luna"), openAiReply()),
  );
  assert.deepEqual(warnings, []);
});

for (const [shorthand, model] of entries(shorthands)) {
  test(`${shorthand} calls ${model}`, async () => {
    assert.equal(await modelCalledBy(shorthand), model);
  });
}

const { context: known } = await failureOf(() =>
  // @ts-expect-error not a provider key
  useLlm("acme.chat.v1"),
);
assert.ok(Array.isArray(known.availableProviders));
const isNewShorthand = (name: unknown): name is UseLlmKey =>
  typeof name === "string" &&
  !name.endsWith(".v1") &&
  !Object.hasOwn(shorthands, name);

// A build can have shorthands that the table above doesn't list yet. Their exact
// model is unknown here, but it has every part of the shorthand, in order.
for (const shorthand of known.availableProviders.filter(isNewShorthand)) {
  test(`${shorthand} is new and calls the model it is named after`, async () => {
    const model = await modelCalledBy(shorthand);
    const parts = shorthand.slice(shorthand.indexOf(".") + 1).split("-");
    const inOrder = model.split("-").reduce((found, part) => found + Number(part === parts[found]), 0);
    assert.equal(inOrder, parts.length, `${shorthand} calls ${model}`);
  });
}

/** Checks where the request goes and how it signs in, and returns its model. */
async function modelCalledBy(shorthand: UseLlmKey): Promise<string> {
  const family = shorthandFamilies[shorthand.split(".")[0] ?? ""];
  if (family === undefined) return assert.fail(`no family for ${shorthand}`);
  const { request, body, result } = await exchange(useLlm(shorthand), family.reply);
  // Gemini names its model in the URL.
  const model = String(body.model ?? /models\/([^:]+):/.exec(request.url)?.[1]);
  assert.equal(request.method, "POST");
  assert.equal(request.url, family.url(model));
  const authHeaders = ["authorization", "anthropic-version", "x-api-key"];
  assert.deepEqual(
    request.headerNames.filter((name) => authHeaders.includes(name)),
    family.auth,
  );
  assert.equal(request.headerNames.includes("content-type"), true);
  assert.equal(result.getResultText(), "Hi");
  return model;
}

function entries<K extends string, V>(record: Record<K, V>): [K, V][] {
  const list: [K, V][] = [];
  for (const key in record) list.push([key, record[key]]);
  return list;
}

// ------------------------------------------------------------------ requests

type RequestCase = {
  name: string;
  llm: () => BaseLlm;
  reply: WireReply;
  url: string;
  body: Record<string, unknown>;
  messages?: string | IChatMessages;
  options?: CallOptions;
  todo?: string;
};

/**
 * Leaves out what the provider treats as unsaid: the Chat Completions default
 * format, and a model in the body of a Gemini request, whose URL decides it.
 */
function comparable(body: Record<string, unknown>, url: string) {
  const { response_format: format, model, ...rest } = body;
  const isDefault = isDeepStrictEqual(format, { type: "text" });
  return {
    ...rest,
    ...(format === undefined || isDefault ? {} : { response_format: format }),
    ...(model === undefined || url.includes("/v1beta/models/") ? {} : { model }),
  };
}

function checkRequests(cases: RequestCase[]) {
  for (const row of cases) {
    test(row.name, { todo: row.todo ?? false }, async () => {
      const { request, body } = await exchange(
        row.llm(),
        row.reply,
        row.messages,
        row.options,
      );
      assert.equal(request.url, row.url);
      assert.deepEqual(comparable(body, row.url), comparable(row.body, row.url));
    });
  }
}

const sampling = { temperature: 0.2, topP: 0.9, maxTokens: 100 };
const user = { role: "user" as const, content: "Hello" };

checkRequests([
  {
    name: "OpenAI maps every option to its Chat Completions field",
    llm: () =>
      useLlm("openai.chat.v1", {
        model: "gpt-4.1",
        ...sampling,
        stopSequences: ["END"],
        frequencyPenalty: 0.5,
        logitBias: { "50256": -100 },
        useJson: true,
        extraBody: { seed: 7 },
      }),
    reply: openAiReply(),
    url: openAiUrl,
    body: {
      model: "gpt-4.1",
      messages: hello,
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 100,
      stop: ["END"],
      frequency_penalty: 0.5,
      logit_bias: { "50256": -100 },
      response_format: { type: "json_object" },
      seed: 7,
    },
  },
  {
    name: "OpenAI sends only the model and messages when nothing else is set",
    llm: () => useLlm("openai.chat.v1", { model: "gpt-4.1" }),
    reply: openAiReply(),
    url: openAiUrl,
    body: { model: "gpt-4.1", messages: hello },
  },
  {
    name: "OpenAI keeps zero values instead of dropping them as empty",
    llm: () =>
      useLlm("openai.chat.v1", {
        model: "gpt-4.1",
        temperature: 0,
        topP: 0,
        frequencyPenalty: 0,
      }),
    reply: openAiReply(),
    url: openAiUrl,
    body: {
      model: "gpt-4.1",
      messages: hello,
      temperature: 0,
      top_p: 0,
      frequency_penalty: 0,
    },
  },
  {
    name: "OpenAI reasoning models get max_completion_tokens and no sampling",
    llm: () =>
      useLlm("openai.gpt-6-astra", { ...sampling, effort: "high" }),
    reply: openAiReply(),
    url: openAiUrl,
    body: {
      model: "gpt-6-astra",
      messages: hello,
      max_completion_tokens: 100,
      reasoning_effort: "high",
    },
  },
  {
    name: "OpenAI keeps sampling on reasoning models when effort is none",
    llm: () => useLlm("openai.gpt-6-luna", { ...sampling, effort: "none" }),
    reply: openAiReply(),
    url: openAiUrl,
    body: {
      model: "gpt-6-luna",
      messages: hello,
      max_completion_tokens: 100,
      reasoning_effort: "none",
      temperature: 0.2,
      top_p: 0.9,
    },
  },
  {
    name: "OpenAI drops effort for a model that does not reason",
    llm: () =>
      useLlm("openai.chat.v1", { model: "gpt-4.1", effort: "high", ...sampling }),
    reply: openAiReply(),
    url: openAiUrl,
    body: {
      model: "gpt-4.1",
      messages: hello,
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 100,
    },
  },
  {
    name: "OpenAI extraBody wins over a mapped field and replaces it whole",
    llm: () =>
      useLlm("openai.chat.v1", {
        model: "gpt-4.1",
        useJson: true,
        temperature: 0.2,
        extraBody: {
          temperature: 1,
          response_format: { type: "text" },
          metadata: { run: "1" },
        },
      }),
    reply: openAiReply(),
    url: openAiUrl,
    body: {
      model: "gpt-4.1",
      messages: hello,
      temperature: 1,
      response_format: { type: "text" },
      metadata: { run: "1" },
    },
  },
  {
    name: "Anthropic maps every option to its Messages field",
    llm: () =>
      useLlm("anthropic.chat.v1", {
        model: "claude-3-opus-20240229",
        ...sampling,
        topK: 40,
        stopSequences: ["END"],
        metadata: { user_id: "user-1" },
        serviceTier: "standard_only",
        extraBody: { container: "c1" },
      }),
    reply: anthropicReply(),
    url: anthropicUrl,
    body: {
      model: "claude-3-opus-20240229",
      messages: hello,
      temperature: 0.2,
      top_p: 0.9,
      top_k: 40,
      max_tokens: 100,
      stop_sequences: ["END"],
      metadata: { user_id: "user-1" },
      service_tier: "standard_only",
      container: "c1",
    },
  },
  {
    name: "Anthropic fills in max_tokens, which its API requires",
    llm: () => useLlm("anthropic.claude-sonnet-5"),
    reply: anthropicReply(),
    url: anthropicUrl,
    body: { model: "claude-sonnet-5", messages: hello, max_tokens: 4096 },
  },
  {
    name: "Anthropic drops sampling for a model that rejects it",
    llm: () => useLlm("anthropic.claude-opus-5-5", { ...sampling, topK: 5 }),
    reply: anthropicReply(),
    url: anthropicUrl,
    body: { model: "claude-opus-5-5", messages: hello, max_tokens: 100 },
  },
  ...(["minimal", "low", "medium", "high"] as const).map(
    (effort): RequestCase => ({
      name: `Anthropic adaptive models take effort ${effort} as output_config`,
      llm: () => useLlm("anthropic.claude-opus-5", { effort }),
      reply: anthropicReply(),
      url: anthropicUrl,
      body: {
        model: "claude-opus-5",
        messages: hello,
        max_tokens: 4096,
        thinking: { type: "adaptive" },
        output_config: { effort: effort === "minimal" ? "low" : effort },
      },
    }),
  ),
  {
    name: "Anthropic Opus 4.8 escalates high effort and raises max_tokens",
    llm: () => useLlm("anthropic.claude-opus-4-8", { effort: "high" }),
    reply: anthropicReply(),
    url: anthropicUrl,
    body: {
      model: "claude-opus-4-8",
      messages: hello,
      max_tokens: 65536,
      thinking: { type: "adaptive" },
      output_config: { effort: "xhigh" },
    },
  },
  {
    name: "Anthropic Opus 4.7 keeps the caller's maxTokens when it escalates",
    llm: () =>
      useLlm("anthropic.claude-opus-4-7", { effort: "high", maxTokens: 900 }),
    reply: anthropicReply(),
    url: anthropicUrl,
    body: {
      model: "claude-opus-4-7",
      messages: hello,
      max_tokens: 900,
      thinking: { type: "adaptive" },
      output_config: { effort: "xhigh" },
    },
  },
  ...(
    [
      ["minimal", 1024],
      ["low", 4096],
      ["medium", 10240],
      ["high", 32768],
    ] as const
  ).map(
    ([effort, budget]): RequestCase => ({
      name: `Anthropic 4.5 models take effort ${effort} as a thinking budget`,
      llm: () =>
        useLlm("anthropic.claude-sonnet-4-5", { effort, maxTokens: 60000 }),
      reply: anthropicReply(),
      url: anthropicUrl,
      body: {
        model: "claude-sonnet-4-5",
        messages: hello,
        max_tokens: 60000,
        thinking: { type: "enabled", budget_tokens: budget },
      },
    }),
  ),
  {
    name: "Anthropic drops sampling that thinking forbids, keeps topP at 0.95",
    llm: () =>
      useLlm("anthropic.claude-sonnet-4-6", {
        effort: "low",
        temperature: 0.2,
        topK: 5,
        topP: 0.95,
      }),
    reply: anthropicReply(),
    url: anthropicUrl,
    body: {
      model: "claude-sonnet-4-6",
      messages: hello,
      max_tokens: 4096,
      top_p: 0.95,
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
    },
  },
  {
    name: "Anthropic ignores effort on a model without thinking",
    llm: () => useLlm("anthropic.claude-3-5-haiku", { effort: "high" }),
    reply: anthropicReply(),
    url: anthropicUrl,
    body: {
      model: "claude-3-5-haiku-latest",
      messages: hello,
      max_tokens: 4096,
    },
  },
  {
    name: "Gemini maps every option under generationConfig",
    llm: () =>
      useLlm("google.gemini-3.8-flash", {
        ...sampling,
        stopSequences: ["END"],
        effort: "medium",
        extraBody: { safetySettings: [] },
      }),
    reply: geminiReply(),
    url: geminiUrl("gemini-3.8-flash"),
    body: {
      contents: [{ role: "user", parts: [{ text: "Hello" }] }],
      generationConfig: {
        temperature: 0.2,
        topP: 0.9,
        maxOutputTokens: 100,
        stopSequences: ["END"],
        thinkingConfig: { thinkingBudget: 8192 },
      },
      safetySettings: [],
    },
  },
  ...(
    [
      ["minimal", 1024],
      ["low", 1024],
      ["high", 24576],
    ] as const
  ).map(
    ([effort, thinkingBudget]): RequestCase => ({
      name: `Gemini takes effort ${effort} as a thinking budget`,
      llm: () => useLlm("google.gemini-2.5-pro", { effort }),
      reply: geminiReply(),
      url: geminiUrl("gemini-2.5-pro"),
      body: {
        contents: [{ role: "user", parts: [{ text: "Hello" }] }],
        generationConfig: { thinkingConfig: { thinkingBudget } },
      },
    }),
  ),
  {
    name: "Gemini drops effort for a model from before 2.5",
    llm: () => useLlm("google.gemini-2.0-flash", { effort: "high" }),
    reply: geminiReply(),
    url: geminiUrl("gemini-2.0-flash"),
    body: { contents: [{ role: "user", parts: [{ text: "Hello" }] }] },
  },
  {
    name: "xAI maps every option and leaves sampling alone under effort",
    llm: () =>
      useLlm("xai.grok-4.7", {
        ...sampling,
        stopSequences: ["END"],
        frequencyPenalty: 0.5,
        logitBias: { "1": 1 },
        useJson: true,
        effort: "xhigh",
        extraBody: { search_parameters: { mode: "off" } },
      }),
    reply: openAiReply(),
    url: xAiUrl,
    body: {
      model: "grok-4.7",
      messages: hello,
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 100,
      stop: ["END"],
      frequency_penalty: 0.5,
      logit_bias: { "1": 1 },
      response_format: { type: "json_object" },
      reasoning_effort: "xhigh",
      search_parameters: { mode: "off" },
    },
  },
  {
    name: "xAI drops effort for grok-4.20-reasoning, which rejects it",
    llm: () => useLlm("xai.grok-4.20-reasoning", { effort: "high" }),
    reply: openAiReply(),
    url: xAiUrl,
    body: { model: "grok-4.20-0309-reasoning", messages: hello },
  },
  {
    name: "DeepSeek maps every option and accepts effort max",
    llm: () =>
      useLlm("deepseek.v4-pro", {
        ...sampling,
        stopSequences: ["END"],
        useJson: true,
        effort: "max",
        extraBody: { thinking: { type: "enabled" } },
      }),
    reply: openAiReply(),
    url: deepseekUrl,
    body: {
      model: "deepseek-v4-pro",
      messages: hello,
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 100,
      stop: ["END"],
      response_format: { type: "json_object" },
      reasoning_effort: "max",
      thinking: { type: "enabled" },
    },
  },
  {
    name: "DeepSeek ignores effort for deepseek-chat",
    llm: () =>
      useLlm("deepseek.chat.v1", { model: "deepseek-chat", effort: "high" }),
    reply: openAiReply(),
    url: deepseekUrl,
    body: { model: "deepseek-chat", messages: hello },
  },
  {
    name: "Ollama sends the model and messages",
    llm: () => useLlm("ollama.chat.v1", { model: "llama3.3" }),
    reply: ollamaReply(),
    url: ollamaUrl,
    body: { model: "llama3.3", messages: hello },
  },
  {
    name: "Ollama passes extraBody through",
    llm: () => useLlm("ollama.qwen3", { extraBody: { keep_alive: "5m" } }),
    reply: ollamaReply(),
    url: ollamaUrl,
    body: { model: "qwen3", messages: hello, keep_alive: "5m" },
  },
  {
    name: "Bedrock Anthropic maps its options and names its model in the URL",
    llm: () =>
      useLlm("amazon:anthropic.chat.v1", {
        model: claudeOnBedrock,
        maxTokens: 100,
        topP: 0.9,
        extraBody: { anthropic_beta: ["beta-1"] },
      }),
    reply: anthropicReply(),
    url: bedrockUrl(claudeOnBedrock),
    body: {
      anthropic_version: "bedrock-2023-05-31",
      messages: hello,
      max_tokens: 100,
      top_p: 0.9,
      anthropic_beta: ["beta-1"],
    },
  },
  {
    name: "Bedrock Anthropic defaults max_tokens to 10000",
    llm: () =>
      useLlm("amazon:anthropic.chat.v1", { model: claudeOnBedrock }),
    reply: anthropicReply(),
    url: bedrockUrl(claudeOnBedrock),
    body: {
      anthropic_version: "bedrock-2023-05-31",
      messages: hello,
      max_tokens: 10000,
    },
  },
  ...[
    "us.anthropic.claude-opus-4-8-v1:0",
    "arn:aws:bedrock:us-west-2:123456789012:inference-profile/us.anthropic.claude-opus-4-8-v1:0",
    "arn:aws:bedrock:us-west-2::foundation-model/anthropic.claude-opus-4-8-v1:0",
  ].map(
    (model): RequestCase => ({
      name: `Bedrock Anthropic applies effort to ${model}`,
      llm: () =>
        useLlm("amazon:anthropic.chat.v1", { model, effort: "high", topP: 0.9 }),
      reply: anthropicReply(),
      url: bedrockUrl(model),
      body: {
        anthropic_version: "bedrock-2023-05-31",
        messages: hello,
        max_tokens: 65536,
        thinking: { type: "adaptive" },
        output_config: { effort: "xhigh" },
      },
    }),
  ),
  {
    name: "Bedrock Anthropic ignores effort behind an opaque ARN",
    llm: () =>
      useLlm("amazon:anthropic.chat.v1", {
        model:
          "arn:aws:bedrock:us-west-2:123456789012:provisioned-model/abc123",
        effort: "high",
        topP: 0.9,
      }),
    reply: anthropicReply(),
    url: bedrockUrl(
      "arn:aws:bedrock:us-west-2:123456789012:provisioned-model/abc123",
    ),
    body: {
      anthropic_version: "bedrock-2023-05-31",
      messages: hello,
      max_tokens: 10000,
      top_p: 0.9,
    },
  },
  {
    name: "Bedrock Meta maps its options and sends a text prompt",
    llm: () =>
      useLlm("amazon:meta.chat.v1", { model: llamaOnBedrock, ...sampling }),
    reply: llamaReply(),
    url: bedrockUrl(llamaOnBedrock),
    body: {
      prompt: "Hello",
      temperature: 0.2,
      top_p: 0.9,
      max_gen_len: 100,
    },
  },
  {
    name: "Bedrock Meta defaults max_gen_len and uses the region it is given",
    llm: () =>
      useLlm("amazon:meta.chat.v1", {
        model: llamaOnBedrock,
        awsRegion: "eu-west-1",
      }),
    reply: llamaReply(),
    url: bedrockUrl(llamaOnBedrock, "eu-west-1"),
    body: { prompt: "Hello", max_gen_len: 2048 },
  },
]);

for (const [name, llm, reply] of [
  [
    "Bedrock Anthropic",
    () => useLlm("amazon:anthropic.chat.v1", { model: claudeOnBedrock }),
    anthropicReply(),
  ],
  [
    "Bedrock Meta",
    () => useLlm("amazon:meta.chat.v1", { model: llamaOnBedrock }),
    llamaReply(),
  ],
] satisfies [string, () => BaseLlm, WireReply][]) {
  test(`${name} signs its request`, async () => {
    const { request } = await exchange(llm(), reply);
    assert.deepEqual(
      request.headerNames.filter((header) => header !== "host"),
      ["authorization", "content-type", "x-amz-content-sha256", "x-amz-date"],
    );
  });
}

// ------------------------------------------------------ conversation messages

const conversation: IChatMessages = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "One plus one?" },
  { role: "assistant", content: "Two." },
  { role: "user", content: "Plus one?" },
];

const turns = [
  { role: "user", content: "One plus one?" },
  { role: "assistant", content: "Two." },
  { role: "user", content: "Plus one?" },
];

type Fields = Record<string, unknown>;

const conversations: [string, () => BaseLlm, WireReply, Fields][] = [
  [
    "OpenAI",
    () => useLlm("openai.gpt-6-luna"),
    openAiReply(),
    { messages: [{ role: "system", content: "Be brief." }, ...turns] },
  ],
  [
    "xAI",
    () => useLlm("xai.grok-4.7"),
    openAiReply(),
    { messages: [{ role: "system", content: "Be brief." }, ...turns] },
  ],
  [
    "DeepSeek",
    () => useLlm("deepseek.flash"),
    openAiReply(),
    { messages: [{ role: "system", content: "Be brief." }, ...turns] },
  ],
  [
    "Ollama",
    () => useLlm("ollama.qwen3"),
    ollamaReply(),
    { messages: [{ role: "system", content: "Be brief." }, ...turns] },
  ],
  [
    "Anthropic",
    () => useLlm("anthropic.claude-sonnet-5"),
    anthropicReply(),
    { system: "Be brief.", messages: turns },
  ],
  [
    "Bedrock Anthropic",
    () => useLlm("amazon:anthropic.chat.v1", { model: claudeOnBedrock }),
    anthropicReply(),
    { system: "Be brief.", messages: turns },
  ],
  [
    "Gemini",
    () => useLlm("google.gemini-3.8-flash"),
    geminiReply(),
    {
      system_instruction: { parts: [{ text: "Be brief." }] },
      contents: [
        { role: "user", parts: [{ text: "One plus one?" }] },
        { role: "model", parts: [{ text: "Two." }] },
        { role: "user", parts: [{ text: "Plus one?" }] },
      ],
    },
  ],
  [
    "Bedrock Meta",
    () => useLlm("amazon:meta.chat.v1", { model: llamaOnBedrock }),
    llamaReply(),
    {
      prompt:
        "System: Be brief.\nUser: One plus one?\nAssistant: Two.\nUser: Plus one?",
    },
  ],
];

for (const [name, llm, reply, expected] of conversations) {
  test(`${name} places the system prompt and turns where its API wants them`, async () => {
    const { body } = await exchange(llm(), reply, conversation);
    for (const [field, value] of Object.entries(expected)) {
      const sent = body[field];
      // Blank lines around a transcript mean nothing to a text model.
      const plain = typeof sent === "string" ? sent.trim() : sent;
      assert.deepEqual(plain, value, field);
    }
  });
}

for (const system of [["Be brief."], ["Be brief.", "Say hello."]]) {
  const todo = system.length > 1 && "contents is empty, so there is nothing to answer";
  test(`Gemini gets a turn to answer when all it has is ${system.length} system message(s)`, { todo }, async () => {
    const { body } = await exchange(
      useLlm("google.gemini-3.8-flash"),
      geminiReply(),
      system.map((content) => ({ role: "system", content })),
    );
    assert.ok(Array.isArray(body.contents));
    assert.notEqual(body.contents.length, 0);
  });
}

test("sending a conversation leaves the caller's messages untouched", async () => {
  const before = structuredClone(conversation);
  for (const [, llm, reply] of conversations) {
    await exchange(llm(), reply, conversation);
  }
  assert.deepEqual(conversation, before);
});

// -------------------------------------------------------------------- images

const pixel = "iVBORw0KGgo=";
const withImage = (url: string): IChatMessages => [
  {
    role: "user",
    content: [
      { type: "text", text: "What is this?" },
      { type: "image_url", image_url: { url } },
    ],
  },
];
const dataUri = withImage(`data:image/png;base64,${pixel}`);
const remote = withImage("https://example.com/cat.png");
const question = { type: "text", text: "What is this?" };

checkRequests([
  {
    name: "OpenAI sends an image as an image_url block",
    llm: () => useLlm("openai.gpt-6-astra"),
    reply: openAiReply(),
    url: openAiUrl,
    messages: remote,
    body: { model: "gpt-6-astra", messages: remote },
  },
  {
    name: "xAI sends a base64 image as an image_url block",
    llm: () => useLlm("xai.grok-4.7"),
    reply: openAiReply(),
    url: xAiUrl,
    messages: dataUri,
    body: { model: "grok-4.7", messages: dataUri },
  },
  {
    name: "Anthropic sends a remote image as a url source",
    llm: () => useLlm("anthropic.claude-sonnet-5"),
    reply: anthropicReply(),
    url: anthropicUrl,
    messages: remote,
    body: {
      model: "claude-sonnet-5",
      max_tokens: 4096,
      messages: [
        {
          role: "user",
          content: [
            question,
            {
              type: "image",
              source: { type: "url", url: "https://example.com/cat.png" },
            },
          ],
        },
      ],
    },
  },
  {
    name: "Bedrock Anthropic sends a base64 image as a base64 source",
    llm: () => useLlm("amazon:anthropic.chat.v1", { model: claudeOnBedrock }),
    reply: anthropicReply(),
    url: bedrockUrl(claudeOnBedrock),
    messages: dataUri,
    body: {
      anthropic_version: "bedrock-2023-05-31",
      max_tokens: 10000,
      messages: [
        {
          role: "user",
          content: [
            question,
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: pixel },
            },
          ],
        },
      ],
    },
  },
  {
    name: "Gemini sends a base64 image as inlineData",
    llm: () => useLlm("google.gemini-3.8-flash"),
    reply: geminiReply(),
    url: geminiUrl("gemini-3.8-flash"),
    messages: dataUri,
    body: {
      contents: [
        {
          role: "user",
          parts: [
            { text: "What is this?" },
            { inlineData: { mimeType: "image/png", data: pixel } },
          ],
        },
      ],
    },
  },
  {
    name: "Ollama sends a base64 image in the message's images list",
    llm: () => useLlm("ollama.gemma3"),
    reply: ollamaReply(),
    url: ollamaUrl,
    messages: dataUri,
    body: {
      model: "gemma3",
      messages: [{ role: "user", content: "What is this?", images: [pixel] }],
    },
  },
]);

const imageRejections: [string, () => BaseLlm, IChatMessages][] = [
  [
    "Bedrock Anthropic, which can't fetch a remote image",
    () => useLlm("amazon:anthropic.chat.v1", { model: claudeOnBedrock }),
    remote,
  ],
  [
    "Gemini, which can't fetch a web image",
    () => useLlm("google.gemini-3.8-flash"),
    remote,
  ],
  [
    "Ollama, which can't fetch a remote image",
    () => useLlm("ollama.gemma3"),
    remote,
  ],
  [
    "Bedrock Meta, which takes no images",
    () => useLlm("amazon:meta.chat.v1", { model: llamaOnBedrock }),
    dataUri,
  ],
];

for (const [name, llm, messages] of imageRejections) {
  test(`An image is refused before any request to ${name}`, async () => {
    await withWire([], async () => {
      const { code, category } = await failureOf(() => llm().call(messages));
      assert.equal(code, "prompt.invalid_messages");
      assert.equal(category, "prompt");
    });
  });
}

// --------------------------------------------------- tools and structured output

const weatherParameters = {
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"],
};
const tools = [
  {
    name: "get_weather",
    description: "Current weather for a city",
    parameters: weatherParameters,
  },
];
const openAiTool = (strict: boolean) => ({
  type: "function",
  function: {
    name: "get_weather",
    description: "Current weather for a city",
    parameters: weatherParameters,
    strict,
  },
});
const anthropicTool = {
  name: "get_weather",
  description: "Current weather for a city",
  input_schema: weatherParameters,
};

const openAiFamily: [string, () => BaseLlm, string, string][] = [
  ["OpenAI", () => useLlm("openai.gpt-6-astra"), openAiUrl, "gpt-6-astra"],
  ["xAI", () => useLlm("xai.grok-4.7"), xAiUrl, "grok-4.7"],
  ["DeepSeek", () => useLlm("deepseek.flash"), deepseekUrl, "deepseek-flash"],
];

checkRequests(
  openAiFamily.flatMap(([name, llm, url, model]): RequestCase[] => [
    ...(
      [
        ["auto", "auto"],
        ["any", "required"],
        ["none", "none"],
      ] as const
    ).map(
      ([functionCall, tool_choice]): RequestCase => ({
        name: `${name} sends tools with functionCall ${functionCall}`,
        llm,
        url,
        reply: openAiReply(),
        options: { functions: tools, functionCall },
        body: {
          model,
          messages: hello,
          tools: [openAiTool(false)],
          tool_choice,
        },
      }),
    ),
    {
      name: `${name} marks tools strict when asked`,
      llm,
      url,
      reply: openAiReply(),
      options: {
        functions: tools,
        functionCall: "auto",
        functionCallStrictInput: true,
      },
      body: {
        model,
        messages: hello,
        tools: [openAiTool(true)],
        tool_choice: "auto",
      },
    },
    {
      name: `${name} gives a tool without parameters an empty object schema`,
      llm,
      url,
      reply: openAiReply(),
      options: {
        functions: [{ name: "now", description: "Current time" }],
        functionCall: "auto",
      },
      body: {
        model,
        messages: hello,
        tools: [
          {
            type: "function",
            function: {
              name: "now",
              description: "Current time",
              parameters: { type: "object", properties: {}, required: [] },
              strict: false,
            },
          },
        ],
        tool_choice: "auto",
      },
    },
    {
      name: `${name} requests structured output for a JSON schema`,
      llm,
      url,
      reply: openAiReply(),
      options: { jsonSchema: weatherParameters },
      body: {
        model,
        messages: hello,
        response_format:
          name === "DeepSeek"
            ? { type: "json_object" }
            : {
                type: "json_schema",
                json_schema: {
                  name: "output",
                  strict: false,
                  schema: weatherParameters,
                },
              },
      },
    },
  ]),
);

const luna = "gpt-6-luna";
checkRequests([
  {
    name: "gpt-6-luna turns reasoning off for tools, which it needs",
    llm: () => useLlm("openai.gpt-6-luna"),
    url: openAiUrl,
    reply: openAiReply(),
    options: { functions: tools, functionCall: "auto" },
    body: {
      model: luna,
      messages: hello,
      tools: [openAiTool(false)],
      tool_choice: "auto",
      reasoning_effort: "none",
    },
  },
  {
    name: "gpt-6.1-terra turns reasoning off for tools, which it needs",
    todo: "reasoning stays on, and OpenAI answers tools with a 400",
    llm: () => useLlm("openai.chat.v1", { model: "gpt-6.1-terra" }),
    url: openAiUrl,
    reply: openAiReply(),
    options: { functions: tools, functionCall: "auto" },
    body: {
      model: "gpt-6.1-terra",
      messages: hello,
      tools: [openAiTool(false)],
      tool_choice: "auto",
      reasoning_effort: "none",
    },
  },
  ...(
    [
      ["auto", { type: "auto" }],
      ["any", { type: "any" }],
      [{ name: "get_weather" }, { type: "tool", name: "get_weather" }],
    ] as const
  ).flatMap(([functionCall, tool_choice]): RequestCase[] => [
    {
      name: `Anthropic sends tools with functionCall ${JSON.stringify(functionCall)}`,
      llm: () => useLlm("anthropic.claude-sonnet-5"),
      url: anthropicUrl,
      reply: anthropicReply(),
      options: { functions: tools, functionCall },
      body: {
        model: "claude-sonnet-5",
        max_tokens: 4096,
        messages: hello,
        tools: [anthropicTool],
        tool_choice,
      },
    },
    {
      name: `Bedrock Anthropic sends tools with functionCall ${JSON.stringify(functionCall)}`,
      llm: () => useLlm("amazon:anthropic.chat.v1", { model: claudeOnBedrock }),
      url: bedrockUrl(claudeOnBedrock),
      reply: anthropicReply(),
      options: { functions: tools, functionCall },
      body: {
        anthropic_version: "bedrock-2023-05-31",
        max_tokens: 10000,
        messages: hello,
        tools: [anthropicTool],
        tool_choice,
      },
    },
  ]),
  {
    name: "Anthropic sends no tools at all when functionCall is none",
    llm: () => useLlm("anthropic.claude-sonnet-5"),
    url: anthropicUrl,
    reply: anthropicReply(),
    options: { functions: tools, functionCall: "none" },
    body: { model: "claude-sonnet-5", max_tokens: 4096, messages: hello },
  },
]);

for (const mode of ["auto", "any", "none"] as const) {
  test(`Gemini sends tools with functionCall ${mode}`, async () => {
    const { body } = await exchange(
      useLlm("google.gemini-3.8-flash"),
      geminiReply(),
      "Hello",
      { functions: tools, functionCall: mode },
    );
    assert.deepEqual(body.tools, [
      {
        functionDeclarations: [
          {
            name: "get_weather",
            description: "Current weather for a city",
            parameters: weatherParameters,
          },
        ],
      },
    ]);
    const config = asRecord(asRecord(body.toolConfig).functionCallingConfig);
    // Google reads the enum in either case.
    assert.equal(String(config.mode).toUpperCase(), mode.toUpperCase());
  });
}

test("Anthropic refuses a forced tool call under extended thinking", async () => {
  await withWire([], async () => {
    const llm = useLlm("anthropic.claude-sonnet-4-5", { effort: "low" });
    const { code } = await failureOf(() =>
      llm.call("Hello", { functions: tools, functionCall: "any" }),
    );
    assert.equal(code, "configuration.incompatible_options");
  });
});

test("Anthropic allows a forced tool call under adaptive thinking", async () => {
  const { body } = await exchange(
    useLlm("anthropic.claude-opus-5", { effort: "low" }),
    anthropicReply(),
    "Hello",
    { functions: tools, functionCall: "any" },
  );
  assert.deepEqual(body.tool_choice, { type: "any" });
  assert.deepEqual(body.thinking, { type: "adaptive" });
});

// https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools#forcing-tool-use
for (const [name, make] of [
  ["Opus 5.5", () => useLlm("anthropic.claude-opus-5-5")],
  ["Sonnet 5.5", () => useLlm("anthropic.claude-sonnet-5-5")],
  ["Fable 5.1", () => useLlm("anthropic.claude-fable-5-1")],
  ["Fable 5.2", () => useLlm("anthropic.claude-fable-5-2")],
  ["Opus 5.6 by its id", () => useLlm("anthropic.chat.v1", { model: "claude-opus-5-6" })],
  [
    "Opus 5.5 on Bedrock",
    () => useLlm("amazon:anthropic.chat.v1", { model: "us.anthropic.claude-opus-5-5-v1:0" }),
  ],
] satisfies [string, () => BaseLlm][]) {
  for (const functionCall of ["any", { name: "get_weather" }] satisfies CallOptions["functionCall"][]) {
    const choice = functionCall === "any" ? "any tool" : "a named tool";
    test(
      `${name} can't be forced to call ${choice}, and nothing is sent`,
      { todo: "the request is sent, and Anthropic answers it with a 400" },
      () =>
        withWire([], async () => {
          const { code } = await failureOf(() =>
            make().call("Hello", { functions: tools, functionCall }),
          );
          assert.equal(code, "configuration.incompatible_options");
        }),
    );
  }
}

for (const [name, make] of [
  ["Opus 5", () => useLlm("anthropic.claude-opus-5")],
  ["Sonnet 5", () => useLlm("anthropic.claude-sonnet-5")],
  ["Fable 5", () => useLlm("anthropic.claude-fable-5")],
  ["Haiku 5.5", () => useLlm("anthropic.claude-haiku-5-5")],
] satisfies [string, () => BaseLlm][]) {
  test(`${name} can still be forced to call a tool`, async () => {
    const { body } = await exchange(make(), anthropicReply(), "Hello", {
      functions: tools,
      functionCall: { name: "get_weather" },
    });
    assert.deepEqual(body.tool_choice, { type: "tool", name: "get_weather" });
  });
}

test("A tool definition is not changed by any provider", async () => {
  const definition = [
    {
      name: "get_weather",
      description: "Current weather for a city",
      parameters: { ...weatherParameters, additionalProperties: false },
    },
  ];
  const before = structuredClone(definition);
  for (const [, llm, reply] of conversations) {
    await exchange(llm(), reply, "Hello", {
      functions: definition,
      functionCall: "auto",
    });
  }
  assert.deepEqual(definition, before);
});

test("OpenAI structured output leaves out schema defaults, which it rejects", async () => {
  const schema = {
    type: "object",
    properties: { limit: { type: "integer", default: 10 } },
  };
  const before = structuredClone(schema);
  const { body } = await exchange(
    useLlm("openai.gpt-6-astra"),
    openAiReply(),
    "Hello",
    { jsonSchema: schema },
  );
  const format = asRecord(asRecord(body.response_format).json_schema);
  assert.deepEqual(format.schema, {
    type: "object",
    properties: { limit: { type: "integer" } },
  });
  assert.deepEqual(schema, before);
});

// ------------------------------------------------------------------- replies

type ReplyCase = {
  name: string;
  llm: () => BaseLlm;
  reply: WireReply;
  output: Omit<Output, "created">;
  created?: number;
  todo?: string;
};

const openAi = () => useLlm("openai.gpt-6-astra");
const claude = () => useLlm("anthropic.claude-sonnet-5");
const gemini = () => useLlm("google.gemini-3.8-flash");
const text = (value: string) => ({ type: "text" as const, text: value });

const replies: ReplyCase[] = [
  {
    name: "OpenAI text with cached tokens",
    llm: openAi,
    created: 1760000000,
    reply: {
      body: {
        id: "chatcmpl-9x1",
        object: "chat.completion",
        created: 1760000000,
        model: "gpt-6-astra-2026-08-01",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "Hello there",
              refusal: null,
              annotations: [],
            },
            logprobs: null,
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 40,
          total_tokens: 1240,
          prompt_tokens_details: { cached_tokens: 1024, audio_tokens: 0 },
          completion_tokens_details: { reasoning_tokens: 32 },
        },
        service_tier: "default",
        system_fingerprint: "fp_1",
      },
    },
    output: {
      id: "chatcmpl-9x1",
      name: "gpt-6-astra-2026-08-01",
      stopReason: "stop",
      content: [text("Hello there")],
      options: [],
      usage: {
        input_tokens: 1200,
        output_tokens: 40,
        total_tokens: 1240,
        cache_read_input_tokens: 1024,
      },
    },
  },
  {
    name: "OpenAI parallel tool calls",
    llm: openAi,
    created: 1760000000,
    reply: openAiReply(
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Accra"}' },
          },
          {
            id: "call_2",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Kumasi"}' },
          },
        ],
      },
      "tool_calls",
    ),
    output: {
      id: "chatcmpl-1",
      name: "replying-model",
      stopReason: "tool_calls",
      content: [
        {
          type: "function_use",
          functionId: "call_1",
          name: "get_weather",
          input: { city: "Accra" },
        },
        {
          type: "function_use",
          functionId: "call_2",
          name: "get_weather",
          input: { city: "Kumasi" },
        },
      ],
      options: [],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    },
  },
  {
    name: "OpenAI several choices",
    llm: openAi,
    created: 1760000000,
    reply: {
      body: {
        id: "chatcmpl-3",
        object: "chat.completion",
        created: 1760000000,
        model: "gpt-6-astra",
        choices: ["one", "two", "three"].map((content, index) => ({
          index,
          message: { role: "assistant", content },
          finish_reason: "stop",
        })),
        usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 },
      },
    },
    output: {
      id: "chatcmpl-3",
      name: "gpt-6-astra",
      stopReason: "stop",
      content: [text("one")],
      options: [[text("two")], [text("three")]],
      usage: { input_tokens: 3, output_tokens: 3, total_tokens: 6 },
    },
  },
  {
    name: "xAI text with reasoning kept out of the answer",
    llm: () => useLlm("xai.grok-4.7"),
    created: 1760000000,
    reply: {
      body: {
        id: "grok-1",
        object: "chat.completion",
        created: 1760000000,
        model: "grok-4.7",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "42",
              reasoning_content: "Let me think.",
              refusal: null,
            },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 20,
          completion_tokens: 1,
          total_tokens: 121,
          prompt_tokens_details: { cached_tokens: 0 },
          completion_tokens_details: { reasoning_tokens: 100 },
        },
      },
    },
    output: {
      id: "grok-1",
      name: "grok-4.7",
      stopReason: "stop",
      content: [text("42")],
      options: [],
      usage: {
        input_tokens: 20,
        output_tokens: 1,
        total_tokens: 121,
        cache_read_input_tokens: 0,
      },
    },
  },
  {
    name: "DeepSeek text with its own cache counters",
    llm: () => useLlm("deepseek.flash"),
    created: 1760000000,
    reply: {
      body: {
        id: "ds-1",
        object: "chat.completion",
        created: 1760000000,
        model: "deepseek-flash",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "42",
              reasoning_content: "Let me think.",
            },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 10,
          total_tokens: 110,
          prompt_cache_hit_tokens: 64,
          prompt_cache_miss_tokens: 36,
        },
      },
    },
    output: {
      id: "ds-1",
      name: "deepseek-flash",
      stopReason: "stop",
      content: [text("42")],
      options: [],
      usage: {
        input_tokens: 100,
        output_tokens: 10,
        total_tokens: 110,
        cache_read_input_tokens: 64,
      },
    },
  },
  {
    name: "Anthropic text with cache reads and writes added to input",
    llm: claude,
    reply: {
      body: {
        id: "msg_01",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5",
        content: [{ type: "text", text: "Hello there" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 50,
          cache_creation: {
            ephemeral_5m_input_tokens: 20,
            ephemeral_1h_input_tokens: 30,
          },
        },
      },
    },
    output: {
      id: "msg_01",
      name: "claude-sonnet-5",
      stopReason: "end_turn",
      content: [text("Hello there")],
      usage: {
        input_tokens: 160,
        output_tokens: 5,
        total_tokens: 165,
        cache_read_input_tokens: 100,
        cache_creation_input_tokens: 50,
        cache_creation: {
          ephemeral_5m_input_tokens: 20,
          ephemeral_1h_input_tokens: 30,
        },
      },
    },
  },
  {
    name: "Anthropic thinking kept out of the answer, tool use kept in order",
    llm: claude,
    reply: anthropicReply(
      [
        { type: "thinking", thinking: "I need the weather.", signature: "s" },
        { type: "redacted_thinking", data: "zzz" },
        { type: "text", text: "Checking." },
        {
          type: "tool_use",
          id: "toolu_1",
          name: "get_weather",
          input: { city: "Accra" },
        },
      ],
      "tool_use",
    ),
    output: {
      id: "msg_1",
      name: "replying-model",
      stopReason: "tool_use",
      content: [
        text("Checking."),
        {
          type: "function_use",
          functionId: "toolu_1",
          name: "get_weather",
          input: { city: "Accra" },
        },
      ],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    },
  },
  {
    name: "Gemini text with cached and thinking tokens",
    llm: gemini,
    reply: {
      body: {
        candidates: [
          {
            content: { parts: [{ text: "Hello there" }], role: "model" },
            finishReason: "STOP",
            index: 0,
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 10,
          totalTokenCount: 150,
          thoughtsTokenCount: 40,
          cachedContentTokenCount: 80,
        },
        modelVersion: "gemini-3.8-flash",
        responseId: "g-1",
      },
    },
    output: {
      id: "g-1",
      name: "gemini-3.8-flash",
      stopReason: "stop",
      content: [text("Hello there")],
      options: [],
      usage: {
        input_tokens: 100,
        output_tokens: 10,
        total_tokens: 150,
        cache_read_input_tokens: 80,
      },
    },
  },
  {
    name: "Gemini several candidates",
    llm: gemini,
    reply: {
      body: {
        candidates: ["one", "two"].map((value, index) => ({
          content: { parts: [{ text: value }], role: "model" },
          finishReason: "STOP",
          index,
        })),
        usageMetadata: {
          promptTokenCount: 3,
          candidatesTokenCount: 2,
          totalTokenCount: 5,
        },
        modelVersion: "gemini-3.8-flash",
        responseId: "g-2",
      },
    },
    output: {
      id: "g-2",
      name: "gemini-3.8-flash",
      stopReason: "stop",
      content: [text("one")],
      options: [[text("two")]],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    },
  },
  {
    name: "Gemini thought summaries kept out of the answer",
    todo: "Gemini parts marked thought: true come back as ordinary answer text",
    llm: gemini,
    reply: geminiReply([
      { text: "Let me think.", thought: true },
      { text: "42" },
    ]),
    output: {
      id: "resp-1",
      name: "replying-model",
      stopReason: "stop",
      content: [text("42")],
      options: [],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    },
  },
  {
    name: "Bedrock Anthropic reads usage from the body",
    llm: () => useLlm("amazon:anthropic.chat.v1", { model: claudeOnBedrock }),
    reply: anthropicReply(),
    output: {
      id: "msg_1",
      name: "replying-model",
      stopReason: "end_turn",
      content: [text("Hi")],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    },
  },
];

for (const row of replies) {
  test(`Reply: ${row.name}`, { todo: row.todo ?? false }, async () => {
    const { output } = await exchange(row.llm(), row.reply);
    // options is optional in the published type, so no alternates may be
    // either an empty list or nothing.
    const { options = [], ...rest } = withoutCreated(output);
    const { options: expectedOptions = [], ...expected } = row.output;
    assert.deepEqual(rest, expected);
    assert.deepEqual(options, expectedOptions);
    if (row.created !== undefined) assert.equal(output.created, row.created);
  });
}

test("Reply: Bedrock Meta text", async () => {
  const { output } = await exchange(
    useLlm("amazon:meta.chat.v1", { model: llamaOnBedrock }),
    llamaReply("\n\nHi", "length"),
  );
  assert.deepEqual(output.content, [text("\n\nHi")]);
  assert.equal(output.stopReason, "length");
  assert.deepEqual(output.usage, {
    input_tokens: 3,
    output_tokens: 2,
    total_tokens: 5,
  });
});

test("Reply: Bedrock Meta usage from the response headers", async () => {
  const { output } = await exchange(
    useLlm("amazon:meta.chat.v1", { model: llamaOnBedrock }),
    {
      headers: {
        "x-amzn-bedrock-input-token-count": "7",
        "x-amzn-bedrock-output-token-count": "4",
      },
      body: { generation: "Hi", stop_reason: "stop" },
    },
  );
  assert.deepEqual(output.usage, {
    input_tokens: 7,
    output_tokens: 4,
    total_tokens: 11,
  });
});

test("Reply: Ollama joins its stream into one text", async () => {
  const { output } = await exchange(
    useLlm("ollama.qwen3"),
    ollamaReply(["Hel", "lo ", "there"], { done_reason: "length" }),
  );
  assert.deepEqual(output.content, [text("Hello there")]);
  assert.equal(output.name, "replying-model");
  assert.equal(output.stopReason, "length");
  assert.deepEqual(output.usage, {
    input_tokens: 3,
    output_tokens: 2,
    total_tokens: 5,
  });
});

test("Reply: Gemini parallel tool calls each get their own id", async () => {
  const { output } = await exchange(
    gemini(),
    geminiReply([
      { functionCall: { name: "get_weather", args: { city: "Accra" } } },
      { functionCall: { name: "get_weather", args: { city: "Kumasi" } } },
    ]),
  );
  const ids = output.content.map((item) =>
    item.type === "function_use" ? item.functionId : "not a tool call",
  );
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual(
    output.content.map((item) =>
      item.type === "function_use"
        ? { name: item.name, input: item.input }
        : item,
    ),
    [
      { name: "get_weather", input: { city: "Accra" } },
      { name: "get_weather", input: { city: "Kumasi" } },
    ],
  );
});

test(
  "Reply: getResultText has every text block",
  { todo: "getResultText returns the first content block only, so later text is lost" },
  async () => {
    const { result } = await exchange(
      claude(),
      anthropicReply([
        { type: "text", text: "First. " },
        { type: "text", text: "Second." },
      ]),
    );
    assert.equal(result.getResultText(), "First. Second.");
  },
);

// ----------------------------------------------------------- tool round trips

type RoundTrip = {
  name: string;
  llm: () => BaseLlm;
  call: WireReply;
  answer: WireReply;
  field: "messages" | "contents";
  history: (id: string) => unknown[];
};

const openAiHistory = (id: string) => [
  { role: "user", content: "Weather in Accra?" },
  {
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id,
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Accra"}' },
      },
    ],
  },
  { role: "tool", tool_call_id: id, content: '{"celsius":31}' },
];
const anthropicHistory = (id: string) => [
  { role: "user", content: "Weather in Accra?" },
  {
    role: "assistant",
    content: [
      { type: "tool_use", id, name: "get_weather", input: { city: "Accra" } },
    ],
  },
  {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: id, content: '{"celsius":31}' },
    ],
  },
];
const openAiCall = openAiReply(
  {
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Accra"}' },
      },
    ],
  },
  "tool_calls",
);
const openAiAnswer = openAiReply({ role: "assistant", content: "31 C" });
const anthropicCall = anthropicReply(
  [
    {
      type: "tool_use",
      id: "toolu_1",
      name: "get_weather",
      input: { city: "Accra" },
    },
  ],
  "tool_use",
);
const anthropicAnswer = anthropicReply([{ type: "text", text: "31 C" }]);

const roundTrips: RoundTrip[] = [
  ...openAiFamily.map(
    ([name, llm]): RoundTrip => ({
      name,
      llm,
      call: openAiCall,
      answer: openAiAnswer,
      field: "messages",
      history: openAiHistory,
    }),
  ),
  {
    name: "Anthropic",
    llm: claude,
    call: anthropicCall,
    answer: anthropicAnswer,
    field: "messages",
    history: anthropicHistory,
  },
  {
    name: "Bedrock Anthropic",
    llm: () => useLlm("amazon:anthropic.chat.v1", { model: claudeOnBedrock }),
    call: anthropicCall,
    answer: anthropicAnswer,
    field: "messages",
    history: anthropicHistory,
  },
  {
    name: "Gemini",
    llm: gemini,
    call: geminiReply([
      { functionCall: { name: "get_weather", args: { city: "Accra" } } },
    ]),
    answer: geminiReply([{ text: "31 C" }]),
    field: "contents",
    history: () => [
      { role: "user", parts: [{ text: "Weather in Accra?" }] },
      {
        role: "model",
        parts: [
          { functionCall: { name: "get_weather", args: { city: "Accra" } } },
        ],
      },
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              name: "get_weather",
              response: { result: '{"celsius":31}' },
            },
          },
        ],
      },
    ],
  },
];

/**
 * Leaves out what this test doesn't check: a name on a tool message, which
 * OpenAI ignores, and the signature on a Gemini call, which has its own test.
 */
function comparableHistory(messages: unknown): unknown {
  if (!Array.isArray(messages)) return messages;
  return messages.map((message: unknown) => {
    const fields = asRecord(message);
    if (Array.isArray(fields.parts)) {
      const parts = fields.parts.map((part: unknown) => {
        const { thoughtSignature: _signature, ...rest } = asRecord(part);
        return rest;
      });
      return { ...fields, parts };
    }
    if (fields.role !== "tool") return fields;
    const { name: _name, ...rest } = fields;
    return rest;
  });
}

for (const row of roundTrips) {
  test(`${row.name} completes a tool call, result, answer round trip`, async () => {
    const options: CallOptions = { functions: tools, functionCall: "auto" };
    await withWire([row.call, row.answer], async (wire) => {
      const llm = row.llm();
      const dialogue = createDialogue("weather").addUserMessage(
        "Weather in Accra?",
      );
      const first = await llm.call(dialogue.getHistory(), options);
      const [toolCall] = first.getResultContent();
      if (toolCall?.type !== "function_use") {
        return assert.fail(`Expected a tool call, got ${toolCall?.type}`);
      }
      assert.equal(toolCall.name, "get_weather");
      assert.deepEqual(toolCall.input, { city: "Accra" });

      dialogue
        .addFromOutput(first)
        .addToolMessage('{"celsius":31}', toolCall.name, toolCall.functionId);
      const second = await llm.call(dialogue.getHistory(), options);

      const sent = asRecord(wire.calls[1]?.body);
      assert.deepEqual(
        comparableHistory(sent[row.field]),
        row.history(toolCall.functionId),
      );
      assert.deepEqual(sent.tools, asRecord(wire.calls[0]?.body).tools);
      assert.equal(second.getResultText(), "31 C");
    });
  });
}

test(
  "Gemini returns the thought signature that Gemini 3 tool calls require",
  async () => {
    const call = {
      functionCall: { name: "get_weather", args: { city: "Accra" } },
      thoughtSignature: "c2lnbmF0dXJl",
    };
    await withWire(
      [geminiReply([call]), geminiReply([{ text: "31 C" }])],
      async (wire) => {
        const llm = gemini();
        const first = await llm.call("Weather in Accra?");
        const dialogue = createDialogue("weather")
          .addUserMessage("Weather in Accra?")
          .addFromOutput(first)
          .addToolMessage('{"celsius":31}', "get_weather", "id");
        await llm.call(dialogue.getHistory());
        const contents = asRecord(wire.calls[1]?.body).contents;
        assert.deepEqual(Array.isArray(contents) ? contents[1] : contents, {
          role: "model",
          parts: [call],
        });
      },
    );
  },
);

test("Ollama gets a tool conversation in its own shape", async () => {
  const dialogue = createDialogue("weather")
    .addUserMessage("Weather in Accra?")
    .addToolCallMessage({ id: "call_1", name: "get_weather", arguments: '{"city":"Accra"}' })
    .addToolMessage('{"celsius":31}', "get_weather", "call_1");
  const { body } = await exchange(
    useLlm("ollama.qwen3"),
    ollamaReply(["31 C"]),
    dialogue.getHistory(),
  );
  // Unlike OpenAI, it wants arguments as an object and results named by tool.
  assert.deepEqual(body.messages, [
    { role: "user", content: "Weather in Accra?" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ function: { name: "get_weather", arguments: { city: "Accra" } } }],
    },
    { role: "tool", tool_name: "get_weather", content: '{"celsius":31}' },
  ]);
});

test("Anthropic groups parallel tool results into one user turn", async () => {
  const dialogue = createDialogue("weather")
    .addUserMessage("Accra and Kumasi?")
    .addToolCallMessage({
      id: "toolu_1",
      name: "get_weather",
      arguments: '{"city":"Accra"}',
    })
    .addToolCallMessage({
      id: "toolu_2",
      name: "get_weather",
      arguments: '{"city":"Kumasi"}',
    })
    .addToolMessage("31", "get_weather", "toolu_1")
    .addToolMessage("28", "get_weather", "toolu_2");
  const { body } = await exchange(
    claude(),
    anthropicAnswer,
    dialogue.getHistory(),
  );
  const use = (id: string, city: string) => ({
    type: "tool_use",
    id,
    name: "get_weather",
    input: { city },
  });
  const result = (tool_use_id: string, content: string) => ({
    type: "tool_result",
    tool_use_id,
    content,
  });
  assert.deepEqual(body.messages, [
    { role: "user", content: "Accra and Kumasi?" },
    {
      role: "assistant",
      content: [use("toolu_1", "Accra"), use("toolu_2", "Kumasi")],
    },
    {
      role: "user",
      content: [result("toolu_1", "31"), result("toolu_2", "28")],
    },
  ]);
});

for (const [name, make] of [
  ["OpenAI", openAi],
  ["xAI", () => useLlm("xai.grok-4.7")],
  ["DeepSeek", () => useLlm("deepseek.flash")],
] satisfies [string, () => BaseLlm][]) {
  test(`${name} gets parallel tool calls in one assistant turn`, async () => {
    const first = {
      id: "call_1",
      type: "function",
      function: { name: "get_weather", arguments: '{"city":"Accra"}' },
    };
    const second = {
      id: "call_2",
      type: "function",
      function: { name: "get_weather", arguments: '{"city":"Kumasi"}' },
    };
    await withWire(
      [
        openAiReply(
          { role: "assistant", content: null, tool_calls: [first, second] },
          "tool_calls",
        ),
        openAiAnswer,
      ],
      async (wire) => {
        const llm = make();
        const reply = await llm.call("Accra and Kumasi?");
        const dialogue = createDialogue("weather")
          .addUserMessage("Accra and Kumasi?")
          .addFromOutput(reply)
          .addToolMessage("31", "get_weather", "call_1")
          .addToolMessage("28", "get_weather", "call_2");
        await llm.call(dialogue.getHistory());
        assert.deepEqual(
          comparableHistory(asRecord(wire.calls[1]?.body).messages),
          [
            { role: "user", content: "Accra and Kumasi?" },
            { role: "assistant", content: null, tool_calls: [first, second] },
            { role: "tool", tool_call_id: "call_1", content: "31" },
            { role: "tool", tool_call_id: "call_2", content: "28" },
          ],
        );
      },
    );
  });
}

test("Gemini gets the documented placeholder for a call saved without a signature", async () => {
  const saved = createDialogue("weather")
    .addUserMessage("Accra and Kumasi?")
    .addToolCallMessage({ id: "a", name: "get_weather", arguments: '{"city":"Accra"}' })
    .addToolCallMessage({ id: "b", name: "get_weather", arguments: '{"city":"Kumasi"}' })
    .addToolMessage("31", "get_weather", "a")
    .addToolMessage("28", "get_weather", "b");
  const { body } = await exchange(gemini(), geminiReply(), saved.getHistory());
  const contents = body.contents;
  const parts = asRecord(Array.isArray(contents) ? contents[1] : contents).parts;
  // Google checks the first call of a step and ignores the others.
  assert.deepEqual(
    Array.isArray(parts) && parts.map((part: unknown) => asRecord(part).thoughtSignature),
    ["skip_thought_signature_validator", undefined],
  );
});

test("A Gemini signature is not sent to another provider", async () => {
  await withWire(
    [
      geminiReply([
        { functionCall: { name: "get_weather", args: { city: "Accra" } }, thoughtSignature: "c2lnbmF0dXJl" },
      ]),
      openAiAnswer,
      anthropicAnswer,
    ],
    async (wire) => {
      const dialogue = createDialogue("weather")
        .addUserMessage("Weather in Accra?")
        .addFromOutput(await gemini().call("Weather in Accra?"));
      const call = dialogue.getHistory()[1];
      const id = call?.role === "function_call" ? call.function_call.id : undefined;
      dialogue.addToolMessage("31", "get_weather", id ?? assert.fail("no id"));
      await openAi().call(dialogue.getHistory());
      await claude().call(dialogue.getHistory());
      for (const { body } of wire.calls.slice(1)) {
        assert.equal(/signature|c2lnbmF0dXJl/i.test(JSON.stringify(body)), false);
      }
    },
  );
});

// ------------------------------------------------------ mock, custom, metadata

test("The mock provider answers without a request", async () => {
  await withWire([], async () => {
    const result = await useLlm("openai.chat-mock.v1", {}).call([user]);
    assert.equal(
      result.getResultText(),
      `Hello world from LLM! The input was ${JSON.stringify(hello)}`,
    );
  });
});

test("The mock provider returns mockResponse exactly", async () => {
  await withWire([], async () => {
    const llm = useLlm("openai.chat-mock.v1", { mockResponse: '{"a": [1]}' });
    assert.equal((await llm.call("Hello")).getResultText(), '{"a": [1]}');
  });
});

test("A custom configuration maps options, headers and the reply", async () => {
  const custom = useLlmConfiguration({
    key: "acme",
    provider: "openai.chat",
    endpoint: "https://api.acme.test/{{region}}/generate",
    method: "POST",
    headers: `{"X-Acme-Key": "{{apiKey}}", "Content-Type": "application/json"}`,
    options: {
      apiKey: { required: [true, "API key is required"] },
      region: { default: "eu" },
      heat: { default: 0.7 },
    },
    mapBody: {
      prompt: { key: "input.messages" },
      heat: { key: "config.heat", transform: (value: number) => value * 10 },
    },
    transformResponse: (reply: { reply: string }) => ({
      id: "acme-1",
      name: "acme-large",
      created: 1,
      stopReason: "stop",
      content: [{ type: "text", text: reply.reply }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    }),
  });
  const { request, body, output, result } = await exchange(
    custom({ apiKey: "acme-key-1234567890" }),
    { body: { reply: "From Acme" } },
    [user],
  );
  assert.equal(request.url, "https://api.acme.test/eu/generate");
  assert.equal(request.headerNames.includes("x-acme-key"), true);
  assert.deepEqual(body, { input: { messages: hello }, config: { heat: 7 } });
  assert.equal(result.getResultText(), "From Acme");
  const { options = [], ...rest } = output;
  assert.deepEqual(options, []);
  assert.deepEqual(rest, {
    id: "acme-1",
    name: "acme-large",
    created: 1,
    stopReason: "stop",
    content: [text("From Acme")],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  });
});

test("A custom configuration names the required option that is missing", async () => {
  const custom = useLlmConfiguration({
    key: "acme",
    provider: "openai.chat",
    endpoint: "https://api.acme.test/generate",
    method: "POST",
    headers: "{}",
    options: { tenant: { required: [true, "Tenant is required"] } },
    mapBody: { prompt: { key: "messages" } },
  });
  await withWire([], async () => {
    const { code, message } = await failureOf(() => custom().call("Hello"));
    assert.equal(code, "configuration.missing_option");
    assert.equal(message, "Tenant is required");
  });
});

test("An OpenAI-compatible server needs only an endpoint and a key", async () => {
  const local = useLlmConfiguration(
    createOpenAiCompatibleConfiguration({
      key: "local-llama",
      provider: "local.llama",
      endpoint: "http://localhost:8080/v1/chat/completions",
      apiKeyMapping: ["apiKey", ""],
      requireApiKey: false,
    }),
  );
  const { request, body, result } = await exchange(
    local({ model: "llama-3.3-70b", temperature: 0.5 }),
    openAiReply(),
  );
  assert.equal(request.url, "http://localhost:8080/v1/chat/completions");
  assert.deepEqual(comparable(body, request.url), {
    model: "llama-3.3-70b",
    messages: hello,
    temperature: 0.5,
  });
  assert.equal(result.getResultText(), "Hi");
});

test("An OpenAI-compatible server can declare its own reasoning rules", async () => {
  const local = useLlmConfiguration(
    createOpenAiCompatibleConfiguration({
      key: "local-reasoner",
      provider: "local.reasoner",
      endpoint: "http://localhost:8080/v1/chat/completions",
      apiKeyMapping: ["apiKey", ""],
      requireApiKey: false,
      isReasoningModel: (model) => model.startsWith("think-"),
      reasoningEfforts: ["low", "high"],
      reasoningMaxTokensKey: "max_reasoning_tokens",
      reasoningSamplingAllowedEfforts: ["low"],
    }),
  );
  const send = async (model: string, effort: "low" | "high") => {
    const options = { model, effort, maxTokens: 9, temperature: 0.5 };
    const { body } = await exchange(local(options), openAiReply());
    return comparable(body, "");
  };
  assert.deepEqual(await send("think-1", "high"), {
    model: "think-1",
    messages: hello,
    reasoning_effort: "high",
    max_reasoning_tokens: 9,
  });
  assert.deepEqual(await send("think-1", "low"), {
    model: "think-1",
    messages: hello,
    reasoning_effort: "low",
    max_reasoning_tokens: 9,
    temperature: 0.5,
  });
  assert.deepEqual(await send("plain-1", "high"), {
    model: "plain-1",
    messages: hello,
    max_tokens: 9,
    temperature: 0.5,
  });
});

test("An llm carries its trace id and hides its key in metadata", async () => {
  const llm = useLlm("openai.gpt-6-astra", { openAiApiKey: "sk-option-123456" });
  assert.equal(llm.getTraceId(), null);
  llm.withTraceId("trace-1");
  assert.equal(llm.getTraceId(), "trace-1");
  await exchange(llm, openAiReply());
  const metadata = llm.getMetadata();
  assert.equal(metadata.traceId, "trace-1");
  assert.equal(metadata.timeout, 30000);
  assert.equal(metadata.maxDelay, 5000);
  assert.equal(metadata.numOfAttempts, 2);
  assert.equal(metadata.jitter, "none");
  assert.equal(metadata.metrics.total_calls, 1);
  assert.equal(metadata.metrics.total_call_success, 1);
  assert.equal(metadata.metrics.total_call_retry, 0);
  assert.equal(metadata.metrics.total_call_error, 0);
  assert.equal(JSON.stringify(metadata).includes("sk-option-123456"), false);
});

const badLimits: [string, Record<string, number>][] = [
  ["timeout", { timeout: 0 }],
  ["timeout", { timeout: Number.NaN }],
  ["timeout", { timeout: Number.POSITIVE_INFINITY }],
  ["maxDelay", { maxDelay: -1 }],
  ["numOfAttempts", { numOfAttempts: 0 }],
  ["numOfAttempts", { numOfAttempts: -2 }],
];

for (const [option, options] of badLimits) {
  test(`useLlm refuses ${option} ${Object.values(options).join()}`, async () => {
    const { code, context } = await failureOf(() =>
      useLlm("openai.gpt-6-luna", options),
    );
    assert.equal(code, "configuration.incompatible_options");
    assert.equal(context.option, option);
  });
}

test("A prompt that ends on the assistant is warned about on newer Claude models", async () => {
  const prefill: IChatMessages = [user, { role: "assistant", content: "{" }];
  const newer = await capturedConsole("warn", () =>
    exchange(claude(), anthropicReply(), prefill),
  );
  assert.equal(newer.lines.length, 1);
  assert.equal(newer.lines[0]?.includes("claude-sonnet-5"), true);
  const older = await capturedConsole("warn", () =>
    exchange(useLlm("anthropic.claude-haiku-4-5"), anthropicReply(), prefill),
  );
  assert.deepEqual(older.lines, []);
});
