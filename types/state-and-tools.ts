import {
  BaseStateItem,
  DefaultState,
  DefaultStateItem,
  createCallableExecutor,
  createCoreExecutor,
  createDialogue,
  createState,
  createStateFrom,
  createStateItem,
  guards,
  useExecutors,
} from "llm-exe";
import type { IChatMessages } from "llm-exe";
import type { Equal, Expect, ForNow, IsAny } from "./_assert.ts";

// ------------------------------------------------------------------- state

const state = createState();
const restored = createStateFrom({});
const dialogue = state.createDialogue("chat");
const intent = createStateItem("intent", "unknown");
class Counter extends BaseStateItem<number> {}
const counter = state.createContextItem(new Counter("counter", 0));

export type StateTypes = [
  Expect<Equal<typeof state, DefaultState>>,
  Expect<Equal<typeof restored, DefaultState>>,
  Expect<Equal<typeof counter, Counter>>,
  Expect<Equal<ReturnType<typeof counter.getValue>, number>>,
  Expect<Equal<typeof intent, DefaultStateItem>>,
  // createStateItem<T> takes T and hands back an item that forgot it.
  Expect<ForNow<ReturnType<typeof intent.getValue>, any, string>>,
  Expect<Equal<ReturnType<typeof dialogue.getHistory>, IChatMessages>>,
  Expect<Equal<ReturnType<typeof dialogue.setUserMessage>, typeof dialogue>>,
  Expect<
    Equal<ReturnType<typeof createDialogue>, ReturnType<typeof state.getDialogue>>
  >,
  Expect<Equal<IsAny<ReturnType<typeof state.serialize>>, false>>,
];

const turns: number = state.getContextValue<number>("turns");
const locale: string = state.getContext<string>("locale").getValue();
export const contextValues = { turns, locale };

export function stateMisuse() {
  // @ts-expect-error a counter holds a number
  counter.setValue("one");
  // @ts-expect-error a tool call needs arguments
  dialogue.setToolCallMessage({ name: "lookUp" });
  // @ts-expect-error a tool result needs the tool's name
  dialogue.setToolMessage("done");
}

/** Each guard has to narrow a message to the fields of its role. */
export function sender(message: IChatMessages[number]): string {
  if (guards.isUserMessage(message)) return message.name ?? "user";
  if (guards.isSystemMessage(message)) return message.content;
  if (guards.isAssistantMessage(message)) return message.content;
  return message.role === "function"
    ? message.name
    : message.function_call.name;
}

// --------------------------------------------------------------- callables

const search = createCallableExecutor({
  name: "search",
  description: "Search",
  input: "{}",
  handler: async (input: { query: string }) => ({ hits: [input.query] }),
});
const double = createCallableExecutor({
  name: "double",
  description: "Double",
  input: "{}",
  handler: createCoreExecutor((input: { value: number }) => input.value * 2),
});
const group = useExecutors([search, double]);
type Ran<C extends { execute: (...args: never[]) => Promise<unknown> }> =
  Awaited<ReturnType<C["execute"]>>;

export type CallableTypes = [
  Expect<Equal<Parameters<typeof search.execute>[0], { query: string }>>,
  Expect<Equal<Ran<typeof search>["result"], { hits: string[] }>>,
  Expect<Equal<Parameters<typeof double.execute>[0], { value: number }>>,
  Expect<Equal<Ran<typeof double>["result"], number>>,
  Expect<Equal<ReturnType<typeof group.hasFunction>, boolean>>,
  Expect<
    Equal<
      Awaited<ReturnType<typeof group.validateFunctionInput>>["result"],
      boolean
    >
  >,
  Expect<
    ForNow<Awaited<ReturnType<typeof group.callFunction>>["result"], any, unknown>
  >,
];

export async function callableMisuse() {
  // @ts-expect-error query is text
  await search.execute({ query: 7 });
  // @ts-expect-error a callable needs a description
  createCallableExecutor({ name: "a", input: "{}", handler: () => 1 });
}
