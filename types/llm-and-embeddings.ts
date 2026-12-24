import {
  createEmbedding,
  createOpenAiCompatibleConfiguration,
  useLlm,
  useLlmConfiguration,
} from "llm-exe";
import type {
  AmazonEmbeddingOptions,
  BaseLlm,
  CohereBedrockEmbeddingOptions,
  EmbeddingContentItem,
  EmbeddingInput,
  EmbeddingInputContext,
  EmbeddingProviderKey,
  GenericEmbeddingOptions,
  LlmProvider,
  LlmProviderKey,
  OpenAIModelName,
  OpenAiEmbeddingOptions,
  OutputResultContent,
  OutputResultsFunction,
  OutputUsage,
  UseLlmKey,
} from "llm-exe";
import type { Equal, Expect, IsAny } from "./_assert.ts";

// ------------------------------------------------------------------ useLlm

const llm = useLlm("openai.gpt-4.1", { temperature: 0, maxTokens: 10 });
type CallResult = Awaited<ReturnType<typeof llm.call>>;
type Output = ReturnType<CallResult["getResult"]>;

export type LlmTypes = [
  Expect<Equal<typeof llm, BaseLlm>>,
  Expect<Equal<ReturnType<CallResult["getResultText"]>, string>>,
  Expect<
    Equal<ReturnType<CallResult["getResultContent"]>, OutputResultContent[]>
  >,
  Expect<Equal<IsAny<Output>, false>>,
  Expect<Equal<Output["content"], OutputResultContent[]>>,
  Expect<Equal<Output["options"], OutputResultContent[][] | undefined>>,
  Expect<Equal<Output["usage"], OutputUsage>>,
  Expect<Equal<OutputUsage["input_tokens"], number>>,
  Expect<Equal<OutputUsage["cache_read_input_tokens"], number | undefined>>,
  Expect<Equal<Output["stopReason"], string>>,
];

/** Narrowing on `type` has to reach the fields of each part. */
export function describe(part: OutputResultContent): string {
  if (part.type === "text") return part.text;
  const call: OutputResultsFunction = part;
  return `${call.name} ${call.functionId}`;
}

export type ProviderKeys = [
  Expect<
    Equal<
      LlmProviderKey,
      | "openai.chat.v1"
      | "openai.chat-mock.v1"
      | "anthropic.chat.v1"
      | "amazon:anthropic.chat.v1"
      | "amazon:meta.chat.v1"
      | "xai.chat.v1"
      | "ollama.chat.v1"
      | "google.chat.v1"
      | "deepseek.chat.v1"
    >
  >,
  Expect<Equal<Exclude<LlmProviderKey, UseLlmKey>, never>>,
  Expect<Equal<Parameters<typeof useLlm>[0], UseLlmKey>>,
  Expect<Equal<Extract<LlmProvider, "openai.chat">, "openai.chat">>,
  Expect<"gpt-4o" extends OpenAIModelName ? true : false>,
  Expect<"claude-sonnet-5" extends OpenAIModelName ? false : true>,
];

export async function llmMisuse() {
  // @ts-expect-error not a provider
  useLlm("acme.chat.v1");
  // @ts-expect-error a shorthand has its model already
  useLlm("openai.gpt-4.1", { model: "gpt-4o" });
  // @ts-expect-error not an effort
  useLlm("openai.gpt-5.4", { effort: "extreme" });
  // @ts-expect-error no such option
  useLlm("anthropic.claude-sonnet-4-6", { temprature: 0 });
  // @ts-expect-error a message needs content
  await llm.call([{ role: "user" }]);
  // @ts-expect-error not a role
  await llm.call([{ role: "robot", content: "Hi" }]);
}

// ---------------------------------------------------------- custom configs

const acme = useLlmConfiguration({
  key: "acme",
  provider: "openai.chat",
  endpoint: "https://api.acme.test/{{region}}/generate",
  method: "POST",
  headers: "{}",
  options: { region: { default: "eu" }, heat: {} },
  mapBody: { prompt: { key: "messages" } },
});
const local = useLlmConfiguration(
  createOpenAiCompatibleConfiguration({
    key: "local",
    provider: "local",
    endpoint: "http://localhost:8080/v1/chat/completions",
    apiKeyMapping: ["apiKey", ""],
  }),
);
const acmeLlm = acme({ region: "us", heat: 1 });
type AcmeResult = Awaited<ReturnType<typeof acmeLlm.call>>;

export type CustomConfigTypes = [
  Expect<Equal<ReturnType<AcmeResult["getResultText"]>, string>>,
  Expect<Equal<ReturnType<AcmeResult["getResult"]>, Output>>,
  Expect<Equal<IsAny<ReturnType<typeof local>>, false>>,
];

export const usableAsLlm: BaseLlm[] = [acmeLlm, local({ model: "llama" })];

// -------------------------------------------------------------- embeddings

const openAi = createEmbedding("openai.embedding.v1", {
  model: "text-embedding-3-small",
  baseUrl: "http://localhost:8000/v1",
});
type Embedding = Awaited<ReturnType<typeof openAi.call>>;

const picture: EmbeddingContentItem = {
  content: [
    { type: "text", text: "A cat" },
    { type: "image_url", image_url: { url: "data:image/png;base64,aWJv" } },
  ],
};
export const inputs: EmbeddingInput[] = ["one", ["one", "two"], [picture]];

export type EmbeddingTypes = [
  Expect<Equal<ReturnType<Embedding["getEmbedding"]>, number[]>>,
  Expect<Equal<ReturnType<Embedding["getResult"]>["embedding"], number[][]>>,
  Expect<
    Equal<ReturnType<Embedding["getResult"]>["usage"]["total_tokens"], number>
  >,
  Expect<Equal<Parameters<typeof openAi.call>[0], EmbeddingInput>>,
  Expect<
    Equal<
      EmbeddingProviderKey,
      | "openai.embedding.v1"
      | "amazon.embedding.v1"
      | "amazon:cohere.embedding.v1"
    >
  >,
  Expect<Equal<GenericEmbeddingOptions["dimensions"], number | undefined>>,
  Expect<Equal<OpenAiEmbeddingOptions["baseUrl"], string | undefined>>,
  Expect<Equal<AmazonEmbeddingOptions["model"], string>>,
  Expect<
    Equal<
      CohereBedrockEmbeddingOptions["inputType"],
      | "search_document"
      | "search_query"
      | "classification"
      | "clustering"
      | undefined
    >
  >,
  Expect<Equal<IsAny<EmbeddingInputContext["inputKind"]>, false>>,
];

export async function embeddingMisuse() {
  // @ts-expect-error not a provider
  createEmbedding("acme.embedding.v1", {});
  // @ts-expect-error Titan needs a model
  createEmbedding("amazon.embedding.v1", {});
  createEmbedding("amazon:cohere.embedding.v1", {
    model: "cohere.embed-v4:0",
    // @ts-expect-error not an input type
    inputType: "document",
  });
  // @ts-expect-error a batch is all text or all content items
  await openAi.call(["one", picture]);
}
