import {
  createOpenAiCompatibleConfiguration,
  useLlm,
  useLlmConfiguration,
} from "llm-exe";
import type { BaseLlm } from "llm-exe";
import { ModelChoiceError } from "./errors.ts";

export const providers = [
  "openai",
  "anthropic",
  "google",
  "xai",
  "deepseek",
  "ollama",
  "local",
] as const;
export type Provider = (typeof providers)[number];

/** US dollars per million tokens. */
export type Price = { input: number; output: number };

export type Limits = {
  maxTokens: number;
  timeout: number;
  numOfAttempts: number;
  maxDelay: number;
};

export type DeskModel = {
  provider: Provider;
  model: string;
  price: Price;
  maxTokens: number;
  llm: BaseLlm;
};

export const defaultLimits: Limits = {
  maxTokens: 300,
  timeout: 30_000,
  numOfAttempts: 2,
  maxDelay: 5_000,
};

// Even a small model is slow to load on a laptop that also runs a browser.
const localTimeout = 120_000;
const localModel = "llama3.2:3b";

const localServer = useLlmConfiguration(
  createOpenAiCompatibleConfiguration({
    key: "desk.local",
    provider: "desk.local",
    endpoint: "http://localhost:11434/v1/chat/completions",
    apiKeyMapping: ["localApiKey", ""],
  }),
);

type Row = {
  model: string;
  price: Price;
  /** llm-exe's typed shorthand for the default model. */
  standard(limits: Limits): BaseLlm;
  /** llm-exe's generic form, for any other model the provider serves. */
  custom(model: string, limits: Limits): BaseLlm;
};

// Anthropic and DeepSeek think unless told not to, and thinking counts against
// maxTokens. Claude Haiku 5.5 spent all 300 on it and never answered.
const noThinking = { thinking: { type: "disabled" } };

// One row per provider. To change a default, change its model, shorthand and
// price together. Standard list prices, read on 2026-12-23 from:
//   openai     developers.openai.com/api/docs/pricing
//   anthropic  platform.claude.com/docs/en/about-claude/pricing
//   google     aistudio.google.com/docs/pricing
//   xai        docs.grok.com/docs/models
//   deepseek   api-docs.deepseek.com/quick_start/pricing (the peak rate)
// Very long prompts cost more. The lowest limit is Claude Haiku 5.5's, five
// times the price above 100,000 tokens. Prompts here are cut far below that.
const rows: Record<Provider, Row> = {
  openai: {
    model: "gpt-6-luna",
    price: { input: 0.1, output: 0.5 },
    standard: (limits) =>
      useLlm("openai.gpt-6-luna", { ...limits, effort: "none" }),
    custom: (model, limits) => useLlm("openai.chat.v1", { ...limits, model }),
  },
  anthropic: {
    model: "claude-haiku-5-5",
    price: { input: 0.1, output: 0.5 },
    standard: (limits) =>
      useLlm("anthropic.claude-haiku-5-5", { ...limits, extraBody: noThinking }),
    custom: (model, limits) =>
      useLlm("anthropic.chat.v1", { ...limits, model }),
  },
  google: {
    model: "gemini-3.5-flash-lite",
    price: { input: 0.3, output: 2.5 },
    standard: (limits) => useLlm("google.gemini-3.5-flash-lite", limits),
    custom: (model, limits) => useLlm("google.chat.v1", { ...limits, model }),
  },
  xai: {
    model: "grok-4.3",
    price: { input: 1.25, output: 2.5 },
    standard: (limits) =>
      useLlm("xai.grok-4.3", { ...limits, effort: "minimal" }),
    custom: (model, limits) => useLlm("xai.chat.v1", { ...limits, model }),
  },
  deepseek: {
    model: "deepseek-flash",
    price: { input: 0.3, output: 1.2 },
    standard: (limits) =>
      useLlm("deepseek.flash", { ...limits, extraBody: noThinking }),
    custom: (model, limits) =>
      useLlm("deepseek.chat.v1", { ...limits, model }),
  },
  ollama: {
    model: localModel,
    price: { input: 0, output: 0 },
    standard: (limits) =>
      useLlm("ollama.llama3.2", { ...limits, model: localModel }),
    custom: (model, limits) => useLlm("ollama.chat.v1", { ...limits, model }),
  },
  local: {
    model: localModel,
    price: { input: 0, output: 0 },
    standard: (limits) => localServer({ ...limits, model: localModel }),
    custom: (model, limits) => localServer({ ...limits, model }),
  },
};

export const embeddingModel = {
  model: "text-embedding-3-small",
  dimensions: 256,
  price: { input: 0.02, output: 0 },
} as const;

// A model we have no price for is charged as if it were expensive, so the
// budget stops early instead of late.
const unknownPrice: Price = { input: 5, output: 25 };

const isProvider = (value: string): value is Provider =>
  providers.some((provider) => provider === value);

/** Accepts `openai`, or `openai/gpt-6-luna` for a model without a row. */
export function chooseModel(
  choice: string,
  overrides: Partial<Limits> = {},
): DeskModel {
  const slash = choice.indexOf("/");
  const provider = slash === -1 ? choice : choice.slice(0, slash);
  const model = slash === -1 ? "" : choice.slice(slash + 1);
  if (!isProvider(provider)) {
    throw new ModelChoiceError(
      `Unknown provider "${provider}". Use one of ${providers.join(", ")}`,
    );
  }
  if (slash !== -1 && model === "") {
    throw new ModelChoiceError(`Name a model after "${provider}/"`);
  }
  const row = rows[provider];
  const free = row.price.input === 0 && row.price.output === 0;
  const limits: Limits = {
    ...defaultLimits,
    ...(free ? { timeout: localTimeout } : {}),
    ...overrides,
  };
  const useDefault = model === "" || model === row.model;
  return {
    provider,
    model: useDefault ? row.model : model,
    price: useDefault || free ? row.price : unknownPrice,
    maxTokens: limits.maxTokens,
    llm: useDefault ? row.standard(limits) : row.custom(model, limits),
  };
}
