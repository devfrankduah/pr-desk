import {
  BaseExecutor,
  LlmExecutorOpenAiFunctions,
  LlmFunctionParser,
  LlmNativeFunctionParser,
  createChatPrompt,
  createCoreExecutor,
  createCustomParser,
  createLlmExecutor,
  createLlmFunctionExecutor,
  createParser,
  createPrompt,
  defineSchema,
  guards,
  useLlm,
} from "llm-exe";
import type {
  ExecutionContext,
  ExecutorContext,
  ExecutorEventHookFunction,
  ExecutorExecutionMetadata,
  ExecutorHookMetadataByEvent,
  HookErrorRecord,
  IChatMessages,
  LlmFunctionParserOptions,
  LlmNativeFunctionParserOptions,
  OutputResultContent,
} from "llm-exe";
import type { Equal, Expect, ForNow, IsAny } from "./_assert.ts";

type Runs = { execute: (...args: never[]) => Promise<unknown> };
type Result<E extends Runs> = Awaited<ReturnType<E["execute"]>>;
type Input<E extends Runs> = Parameters<E["execute"]>[0];

const llm = useLlm("openai.gpt-4.1");
type Question = { question: string; tone?: "formal" | "plain" };
const prompt = createChatPrompt<Question>("Answer {{question}}");
const answerSchema = defineSchema({
  type: "object",
  properties: { answer: { type: "string" }, sure: { type: "boolean" } },
  required: ["answer", "sure"],
});
type Answer = { answer: string; sure: boolean };

// ---------------------------------------- input and result of an executor

const plain = createLlmExecutor({ llm, prompt });
const json = createLlmExecutor({
  llm,
  prompt,
  parser: createParser("json", { schema: answerSchema }),
});
const count = createLlmExecutor({
  llm,
  prompt: createPrompt<{ text: string }>("text", "Count {{text}}"),
  parser: createParser("number"),
});
const label = createLlmExecutor({
  llm,
  prompt,
  parser: createParser("stringExtract", { enum: ["bug", "feature"] }),
});
const blocks = createLlmExecutor({
  llm,
  prompt,
  parser: createParser("markdownCodeBlocks"),
});
const custom = createLlmExecutor({
  llm,
  prompt,
  parser: createCustomParser("words", (text) => new Set(text.split(" "))),
});
const fromInput = createLlmExecutor({
  llm,
  prompt: (values: Question) =>
    createChatPrompt<Question>(values.tone === "formal" ? "Good day" : "Hey"),
  parser: createParser("boolean"),
});

export type ExecutorTypes = [
  Expect<Equal<Input<typeof plain>, Question>>,
  Expect<Equal<Result<typeof plain>, string>>,
  Expect<Equal<Input<typeof json>, Question>>,
  Expect<Equal<Result<typeof json>, Answer>>,
  Expect<Equal<Input<typeof count>, { text: string }>>,
  Expect<Equal<Result<typeof count>, number>>,
  Expect<Equal<Result<typeof label>, "bug" | "feature">>,
  Expect<
    Equal<Result<typeof blocks>, { language: string; code: string }[]>
  >,
  Expect<Equal<Result<typeof custom>, Set<string>>>,
  Expect<Equal<Input<typeof fromInput>, Question>>,
  Expect<Equal<Result<typeof fromInput>, boolean>>,
];

export async function executorMisuse() {
  // @ts-expect-error question is required
  await json.execute({});
  // @ts-expect-error question is text
  await json.execute({ question: 7 });
  // @ts-expect-error no such variable
  await json.execute({ question: "Why?", tonne: "formal" });
  // @ts-expect-error not one of the tones
  await json.execute({ question: "Why?", tone: "rude" });
  // @ts-expect-error an executor needs input
  await json.execute();
  // @ts-expect-error no such property on the result
  (await json.execute({ question: "Why?" })).anwser;
}

// ------------------------------------------------------- tool executors

const tools = createLlmFunctionExecutor({
  llm,
  prompt,
  parser: createParser("json", { schema: answerSchema }),
});
const plainTools = createLlmFunctionExecutor({ llm, prompt });
const legacyTools = new LlmExecutorOpenAiFunctions({
  llm,
  prompt,
  parser: createParser("json", { schema: answerSchema }),
});
type LegacyCall = Exclude<Result<typeof legacyTools>, Answer>;
const toolParser = new LlmFunctionParser({ parser: createParser("number") });
const legacyParser = new LlmNativeFunctionParser({
  parser: createParser("number"),
});

export type ToolExecutorTypes = [
  Expect<Equal<Input<typeof tools>, Question>>,
  Expect<Equal<Result<typeof tools>, OutputResultContent[] | Answer>>,
  Expect<Equal<Result<typeof plainTools>, OutputResultContent[] | string>>,
  Expect<Equal<LegacyCall["name"], string>>,
  Expect<ForNow<LegacyCall["arguments"], any, Record<string, unknown>>>,
  Expect<
    Equal<ReturnType<typeof toolParser.parse>, number | OutputResultContent[]>
  >,
  Expect<Equal<IsAny<ReturnType<typeof legacyParser.parse>>, false>>,
  Expect<
    Equal<LlmFunctionParserOptions<typeof toolParser.parser>["parser"], typeof toolParser.parser>
  >,
  Expect<
    Equal<
      LlmNativeFunctionParserOptions<typeof toolParser.parser>,
      LlmFunctionParserOptions<typeof toolParser.parser>
    >
  >,
];

export async function toolMisuse() {
  await tools.execute(
    { question: "Why?" },
    {
      functions: [{ name: "lookUp", description: "Look up", parameters: {} }],
      functionCall: { name: "lookUp" },
      functionCallStrictInput: true,
    },
  );
  await tools.execute(
    { question: "Why?" },
    // @ts-expect-error not a way to pick a tool
    { functions: [], functionCall: "sometimes" },
  );
  await tools.execute(
    { question: "Why?" },
    // @ts-expect-error a tool needs a description
    { functions: [{ name: "lookUp" }] },
  );
}

/** The documented way to read a tool executor's result, without a cast. */
export async function readsToolResult(): Promise<Answer | string[]> {
  const result = await tools.execute({ question: "Why?" }, { functions: [] });
  if (guards.hasFunctionCall(result)) {
    return result.map((item) => (guards.isFunctionCall(item) ? item.name : item.type));
  }
  return result;
}

export async function readsToolResultByItsOtherName(): Promise<string> {
  const result = await plainTools.execute({ question: "Why?" }, { functions: [] });
  return guards.hasToolCall(result) ? String(result.length) : result;
}

// ------------------------------------------------- core and own executors

/** Compiles only for an argument of exactly type T. */
const exactly =
  <T>() =>
  <V>(value: Equal<V, T> extends true ? V : never): V =>
    value;

const twice = createCoreExecutor((input: { value: number }) => input.value * 2);
const later = createCoreExecutor(async (input: { id: string }) => [input.id]);
const traced = createCoreExecutor((input: { id: string }, context) => ({
  id: input.id,
  trace: context?.traceId,
}));
export const watched = createCoreExecutor(
  (input: { value: number }) => String(input.value),
  {
    hooks: {
      onSuccess: (metadata) => {
        exactly<string>()(metadata.output);
        exactly<{ value: number }>()(metadata.input);
      },
    },
  },
);
class Shout extends BaseExecutor<{ text: string }, string> {
  constructor() {
    super("shout", "shout");
  }
  async handler(input: { text: string }): Promise<string> {
    return input.text.toUpperCase();
  }
}
const shout = new Shout();

export type CoreExecutorTypes = [
  Expect<Equal<Input<typeof twice>, { value: number }>>,
  Expect<Equal<Result<typeof twice>, number>>,
  Expect<Equal<Result<typeof later>, string[]>>,
  // Naming the handler's context parameter costs the result its type.
  Expect<
    ForNow<
      Result<typeof traced>,
      unknown,
      { id: string; trace: string | undefined }
    >
  >,
  Expect<Equal<Input<typeof shout>, { text: string }>>,
  Expect<Equal<Result<typeof shout>, string>>,
  Expect<Equal<ReturnType<typeof twice.getTraceId>, string | null>>,
];

/** Members a consumer can read that are any, or a list of any. */
type Untyped<T> = {
  [K in keyof T]-?: IsAny<T[K]> extends true
    ? K
    : T[K] extends readonly (infer Item)[]
      ? IsAny<Item> extends true
        ? K
        : never
      : never;
}[keyof T];

// promptFn is any today. Nothing else may join it.
export type NothingIsUntyped = [
  Expect<Equal<Untyped<typeof twice>, never>>,
  Expect<Equal<Exclude<Untyped<typeof hooked>, "promptFn">, never>>,
];

// ------------------------------------------------------------------ hooks

export const hooked = createLlmExecutor(
  { llm, prompt, parser: createParser("json", { schema: answerSchema }) },
  {
    hooks: {
      onSuccess: (metadata, executor) => {
        exactly<Answer>()(metadata.output);
        exactly<Question>()(metadata.input);
        exactly<IChatMessages | undefined>()(metadata.handlerInput);
        exactly<string>()(executor.id);
        exactly<HookErrorRecord[] | undefined>()(metadata.hookErrors);
      },
      onError: [(metadata) => void exactly<Error>()(metadata.error)],
      onComplete: (metadata) => {
        exactly<Answer | undefined>()(metadata.output);
        exactly<Error | undefined>()(metadata.error);
        exactly<number | null>()(metadata.end);
      },
    },
  },
)
  .on("onSuccess", (metadata) => void exactly<Answer>()(metadata.output))
  .once("onError", (metadata) => void exactly<Error>()(metadata.error));

export function hookMisuse() {
  // @ts-expect-error no such event
  hooked.on("onSucces", () => {});
}

type AnswerHook = ExecutorEventHookFunction<"onSuccess", Question, Answer>;
export type HookTypes = [
  Expect<Equal<Parameters<AnswerHook>[0]["output"], Answer>>,
  Expect<
    Equal<
      keyof ExecutorHookMetadataByEvent,
      "onSuccess" | "onError" | "onComplete"
    >
  >,
  Expect<
    Equal<
      ExecutorHookMetadataByEvent<Question, Answer>["onSuccess"]["output"],
      Answer
    >
  >,
  Expect<
    Equal<
      ExecutorExecutionMetadata<Question, Answer>["output"],
      Answer | undefined
    >
  >,
  Expect<Equal<HookErrorRecord["errorMessage"], string>>,
];

// --------------------------------------------------------------- contexts

type Attributes = { tenant: string };
export type ContextTypes = [
  Expect<Equal<ExecutionContext["traceId"], string | undefined>>,
  Expect<
    Equal<
      ExecutionContext<Question, Answer>["execution"],
      ExecutorExecutionMetadata<Question, Answer>
    >
  >,
  Expect<
    Equal<ExecutionContext<Question, Answer, Attributes>["attributes"], Attributes>
  >,
  Expect<
    Equal<ExecutorContext<Question, Answer, Attributes>["attributes"], Attributes>
  >,
  Expect<Equal<ExecutorContext<Question, Answer>["input"], Question>>,
];
