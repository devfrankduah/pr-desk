import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatPrompt, createLlmExecutor, createParser } from "llm-exe";
import type { BasePrompt, IChatMessages } from "llm-exe";
import { scripted } from "../../testing/wire.ts";
import { chooseModel } from "../../src/desk/models.ts";
import { explainFailure } from "../../src/desk/failures.ts";
import { field, onWire, rejection, says } from "./support.ts";

/**
 * Places where llm-exe 3.0.8 doesn't do what its docs say, found while
 * building PR desk. Each asserts the documented behavior, so it passes once
 * llm-exe is fixed. The app works around all of them.
 */

/** What a prompt looks like by the time an executor sends it. */
const sentBy = <Input extends Record<string, unknown>>(prompt: BasePrompt<Input>, input: Input) =>
  onWire(scripted([says("ok")]), async ({ calls }) => {
    await createLlmExecutor({ llm: chooseModel("openai").llm, prompt }).execute(input);
    return field(calls[0], "messages");
  });

test(
  "an executor renders the else branch of an empty #each",
  { todo: "it sends [object Promise]; format() is right, formatAsync() is not" },
  async () => {
    const prompt = createChatPrompt<{ items: string[] }>("{{#each items}}{{this}}{{else}}none{{/each}}");
    assert.equal(prompt.format({ items: [] })[0]?.content, "none");
    assert.deepEqual(await sentBy(prompt, { items: [] }), [{ role: "system", content: "none" }]);
  },
);

test(
  "an executor renders the names in the DialogueHistory partial",
  { todo: "it sends ': Hello?'; format() is right, formatAsync() is not" },
  async () => {
    const chat: IChatMessages = [
      { role: "user", content: "Hello?" },
      { role: "assistant", content: "We are open." },
    ];
    const prompt = createChatPrompt<{ chat: IChatMessages }>(
      "{{> DialogueHistory key='chat' user='Maya'}}",
    );
    const expected = "Maya: Hello?\nAssistant: We are open.";
    assert.equal(String(prompt.format({ chat })[0]?.content).trim(), expected);
    const sent = await sentBy(prompt, { chat });
    assert.ok(Array.isArray(sent));
    assert.equal(sent[0].content.trim(), expected);
  },
);

test(
  "replaceStringTemplate fills a reply from the executor's input",
  { todo: "the parser gets the execution context instead of the input, so values come out empty" },
  () =>
    onWire(scripted([says("Hello {{name}}! Your order #{{orderId}} has shipped.")]), async () => {
      const text = await createLlmExecutor({
        llm: chooseModel("openai").llm,
        prompt: createChatPrompt<{ name: string; orderId: string }>("Write to {{name}}"),
        parser: createParser("replaceStringTemplate"),
      }).execute({ name: "Alice", orderId: "12345" });
      assert.equal(text, "Hello Alice! Your order #12345 has shipped.");
    }),
);

test(
  "a chat history placeholder keeps the id that ties a tool result to its call",
  { todo: "the id is dropped, so tool_call_id is missing and OpenAI can't match the result" },
  async () => {
    const chat: IChatMessages = [
      { role: "user", content: "What is #7?" },
      {
        role: "function_call",
        content: null,
        function_call: { name: "get", arguments: "{}", id: "call_1" },
      },
      { role: "function", name: "get", content: "A fix.", id: "call_1" },
    ];
    const prompt = createChatPrompt<{ chat: IChatMessages }>("Answer.").addChatHistoryPlaceholder("chat");
    const sent = await sentBy(prompt, { chat });
    assert.ok(Array.isArray(sent));
    assert.equal(sent.at(-1).tool_call_id, "call_1");
  },
);

test(
  "a provider that can't be reached counts as unavailable",
  { todo: "it is reported as llm.provider_http_error, though no HTTP response arrived" },
  () => {
    const refused = new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    return onWire(scripted([refused]), async () => {
      const { llm } = chooseModel("openai", { numOfAttempts: 1 });
      const error = await rejection(llm.call([{ role: "user", content: "Hi" }]));
      assert.equal(explainFailure(error).code, "llm.provider_unavailable");
    });
  },
);
