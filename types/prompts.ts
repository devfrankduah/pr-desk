import { TextPrompt, createChatPrompt, createPrompt } from "llm-exe";
import type { IChatMessages } from "llm-exe";
import type { Equal, Expect } from "./_assert.ts";

type Input = { name: string; history?: IChatMessages };

const chat = createChatPrompt<Input>("Hello {{name}}")
  .addUserMessage("Hi")
  .addAssistantMessage("Hello")
  .addFromHistory([{ role: "user", content: "Again" }])
  .addChatHistoryPlaceholder("history")
  .addMessagePlaceholder("{{name}}", "user");
const chatByName = createPrompt<Input>("chat", "Hello {{name}}");
const text = createPrompt<Input>("text", "Hello {{name}}");
const textByDefault = createPrompt<Input>();

export type PromptTypes = [
  Expect<Equal<Parameters<typeof chat.format>[0], Input>>,
  Expect<Equal<ReturnType<typeof chat.format>, IChatMessages>>,
  Expect<Equal<ReturnType<typeof chat.formatAsync>, Promise<IChatMessages>>>,
  Expect<Equal<typeof chatByName, typeof chat>>,
  Expect<Equal<typeof text, TextPrompt<Input>>>,
  Expect<Equal<typeof textByDefault, TextPrompt<Input>>>,
  // A text prompt renders text, but its type still allows messages.
  Expect<Equal<ReturnType<typeof text.format>, string | IChatMessages>>,
  Expect<Equal<Parameters<typeof text.validate>[0], Input>>,
];

export function promptMisuse() {
  // @ts-expect-error name is required
  chat.format({});
  // @ts-expect-error name is text
  text.format({ name: 7 });
  // @ts-expect-error no such value to take the history from
  chat.addChatHistoryPlaceholder("histroy");
  // @ts-expect-error a tool result needs the tool's name
  chat.addFunctionMessage("done");
  // @ts-expect-error not a validation mode
  createChatPrompt("Hi", { validateInput: "loose" });
}
