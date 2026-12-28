import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BasePrompt,
  ChatPrompt,
  TextPrompt,
  createChatPrompt,
  createPrompt,
  registerHelpers,
  registerPartials,
  utils,
} from "llm-exe";
import type { IChatMessages } from "llm-exe";
import { capturedWarnings, failureOf } from "./_support.ts";

type Input = Record<string, unknown>;
type Options = NonNullable<ConstructorParameters<typeof TextPrompt>[1]>;
type Todo = { format?: string; formatAsync?: string };

/** Both renderers have to give the same text. */
function renders(
  name: string,
  template: string,
  input: Input,
  expected: string,
  extra: { options?: Options; todo?: Todo } = {},
) {
  const { options, todo } = extra;
  test(`format renders ${name}`, { todo: todo?.format ?? false }, () => {
    const prompt = createPrompt<Input>("text", template, options);
    assert.equal(prompt.format(input), expected);
  });
  test(`formatAsync renders ${name}`, { todo: todo?.formatAsync ?? false }, async () => {
    const prompt = createPrompt<Input>("text", template, options);
    assert.equal(await prompt.formatAsync(input), expected);
  });
}

// ------------------------------------------------------ variables and blocks

const eachElseTodo =
  "the else branch of {{#each}} is not awaited, so the prompt says [object Promise]";

renders("a variable", "Hi {{name}}", { name: "Ama" }, "Hi Ama");
renders("a nested variable", "Hi {{user.name}}", { user: { name: "Ama" } }, "Hi Ama");
renders("a list item", "Hi {{users.[1].name}}", { users: [{ name: "A" }, { name: "B" }] }, "Hi B");
renders("a missing variable as nothing", "Hi {{name}}!", {}, "Hi !");
renders("null as nothing", "Hi {{name}}!", { name: null }, "Hi !");
renders("zero and false", "{{a}} {{b}}", { a: 0, b: false }, "0 false");
renders("unicode", "{{city}} 👋", { city: "東京" }, "東京 👋");
renders("a comment as nothing", "a{{! note }}b", {}, "ab");
renders("if", "{{#if on}}yes{{else}}no{{/if}}", { on: true }, "yes");
renders("if on an empty string", "{{#if on}}yes{{else}}no{{/if}}", { on: "" }, "no");
renders("if on an empty list", "{{#if on}}yes{{else}}no{{/if}}", { on: [] }, "no");
renders("if on zero", "{{#if on}}yes{{else}}no{{/if}}", { on: 0 }, "no");
renders("if includeZero", "{{#if on includeZero=true}}yes{{else}}no{{/if}}", { on: 0 }, "yes");
renders("else if", "{{#if a}}1{{else if b}}2{{else}}3{{/if}}", { b: true }, "2");
renders("unless", "{{#unless on}}off{{else}}on{{/unless}}", { on: false }, "off");
renders("each", "{{#each items}}{{this}},{{/each}}", { items: ["a", "b"] }, "a,b,");
renders("each with an index", "{{#each items}}{{@index}}{{this}}{{#unless @last}} {{/unless}}{{/each}}", { items: ["a", "b"] }, "0a 1b");
renders("each over an object", "{{#each map}}{{@key}}={{this}};{{/each}}", { map: { a: 1, b: 2 } }, "a=1;b=2;");
renders("each with a name for the item", "{{#each items as |item|}}{{item.id}}{{/each}}", { items: [{ id: 1 }, { id: 2 }] }, "12");
renders("each on an empty list", "{{#each items}}x{{else}}none{{/each}}", { items: [] }, "none", {
  todo: { formatAsync: eachElseTodo },
});
renders("each on a missing list", "{{#each items}}x{{else}}none{{/each}}", {}, "none", {
  todo: { formatAsync: eachElseTodo },
});
renders("a parent value inside each", "{{#each items}}{{../sep}}{{this}}{{/each}}", { items: ["a", "b"], sep: "-" }, "-a-b");
renders("blocks inside blocks", "{{#each users}}{{#if admin}}{{name}}!{{/if}}{{/each}}", { users: [{ name: "A", admin: true }, { name: "B" }] }, "A!");
renders("with", "{{#with user}}{{name}}{{/with}}", { user: { name: "Ama" } }, "Ama");
renders("with on a missing value", "{{#with user}}{{name}}{{else}}nobody{{/with}}", {}, "nobody", {
  todo: { format: "the sync renderer never takes the else branch of {{#with}}, the async one does" },
});

// ------------------------------------------------------------------ helpers

renders("eq", "{{#eq a 'x'}}yes{{else}}no{{/eq}}", { a: "x" }, "yes");
renders("eq that differs", "{{#eq a 'x'}}yes{{else}}no{{/eq}}", { a: "y" }, "no");
renders("eq against a list", "{{#eq a 'x, y'}}yes{{else}}no{{/eq}}", { a: "y" }, "yes");
const numberTodo = "the value is compared with text, so a number never equals itself";
renders("eq on numbers", "{{#eq a 1}}yes{{else}}no{{/eq}}", { a: 1 }, "yes", {
  todo: { format: numberTodo, formatAsync: numberTodo },
});
renders("neq", "{{#neq a 'x'}}yes{{else}}no{{/neq}}", { a: "y" }, "yes");
renders("neq that matches", "{{#neq a 'x'}}yes{{else}}no{{/neq}}", { a: "x" }, "no");
for (const [a, operator, b, expected] of [
  [1, "==", "1", "yes"],
  [1, "===", "1", "no"],
  [1, "===", 1, "yes"],
  [1, "!=", 2, "yes"],
  [1, "!==", 1, "no"],
  [1, "<", 2, "yes"],
  [2, "<=", 2, "yes"],
  [2, ">", 2, "no"],
  [2, ">=", 2, "yes"],
  [1, "&&", 0, "no"],
  [1, "||", 0, "yes"],
] as const) {
  renders(
    `ifCond ${JSON.stringify(a)} ${operator} ${JSON.stringify(b)}`,
    `{{#ifCond a '${operator}' b}}yes{{else}}no{{/ifCond}}`,
    { a, b },
    expected,
  );
}
renders("pluralize for one", "{{n}} {{pluralize 'item|items' n}}", { n: 1 }, "1 item");
renders("pluralize for two", "{{n}} {{pluralize 'item|items' n}}", { n: 2 }, "2 items");
const zeroTodo = "zero gets the singular: \"0 item\"";
renders("pluralize for none", "{{n}} {{pluralize 'item|items' n}}", { n: 0 }, "0 items", {
  todo: { format: zeroTodo, formatAsync: zeroTodo },
});
renders("getOr with a value", "{{getOr a 'none'}}", { a: "x" }, "x");
renders("getOr without one", "{{getOr a 'none'}}", {}, "none");
renders("getKeyOr with a value", "{{getKeyOr 'a.b' 'none'}}", { a: { b: "x" } }, "x");
renders("getKeyOr without one", "{{getKeyOr 'a.b' 'none'}}", {}, "none");
renders("join", "{{join items}}", { items: ["a", "b"] }, "a, b");
renders("cut", "{{cut text '-'}}", { text: "a-b-c" }, "abc");
renders("substring", "{{substring text 0 3}}", { text: "abcdef" }, "abc");
renders("substring from the middle", "{{substring text 2 4}}", { text: "abcdef" }, "cd");
const substringTodo = "an end past the text returns the whole text and forgets the start";
renders("substring past the end", "{{substring text 2 10}}", { text: "abcd" }, "cd", {
  todo: { format: substringTodo, formatAsync: substringTodo },
});
renders("objectToList", "{{objectToList map}}", { map: { a: "1", b: "2" } }, "- a: 1\n- b: 2");
renders("indentJson", "{{{indentJson map}}}", { map: { a: [1] } }, '{\n  "a": [\n    1\n  ]\n}');
renders("indentJson on one line", "{{{indentJson map 'true'}}}", { map: { a: [1] } }, '{"a":[1]}');
renders("jsonSchemaExample", "{{{jsonSchemaExample 'schema' 'default' 'true'}}}", {
  schema: {
    type: "object",
    properties: { name: { type: "string", default: "Ama" } },
  },
}, '{"name":"Ama"}');

for (const block of ["if", "unless"]) {
  for (const mode of ["format", "formatAsync"] as const) {
    const todo =
      mode === "format"
        ? "a bare Handlebars Error is thrown, not template.invalid_helper_arguments"
        : false;
    test(`${mode} refuses ${block} with two values`, { todo }, async () => {
      const prompt = createPrompt<Input>("text", `{{#${block} a b}}x{{/${block}}}`);
      const { code, category, context } = await failureOf(() =>
        prompt[mode]({ a: 1, b: 2 }),
      );
      assert.equal(code, "template.invalid_helper_arguments");
      assert.equal(category, "template");
      assert.equal(context.helper, block);
    });
  }
}

// ------------------------------------------------------------------ partials

const chatHistory = [
  { role: "user", content: "Hello?" },
  { role: "assistant", content: "Hi! How can I help?" },
  { role: "user", content: 'Say "x < y"' },
];

/** Blank lines around a partial are layout, not content. */
function rendersPartial(
  name: string,
  template: string,
  input: Input,
  expected: string,
  todo: Todo = {},
) {
  for (const mode of ["format", "formatAsync"] as const) {
    test(`${mode} renders the ${name}`, { todo: todo[mode] ?? false }, async () => {
      const prompt = createPrompt<Input>("text", template);
      const text = await prompt[mode](input);
      assert.equal(typeof text === "string" ? text.trim() : text, expected);
    });
  }
}

const namesTodo =
  "the async renderer, which executors use, prints each line without its speaker";
const thoughtTodo = "the Thought line prints step.result, never step.thought";

rendersPartial(
  "MarkdownCode partial",
  "{{> MarkdownCode code='const name=\"Maya\";' language='typescript' }}",
  {},
  '```typescript\nconst name="Maya";\n```',
);
rendersPartial(
  "DialogueHistory partial",
  "{{> DialogueHistory key='chat' }}",
  { chat: chatHistory },
  'User: Hello?\nAssistant: Hi! How can I help?\nUser: Say "x < y"',
  { formatAsync: namesTodo },
);
rendersPartial(
  "DialogueHistory partial with a title and names",
  "{{> DialogueHistory title='The conversation is below:' key='chat' user='Maya' assistant='Bot' }}",
  { chat: chatHistory.slice(0, 2) },
  "The conversation is below:\nMaya: Hello?\nBot: Hi! How can I help?",
  { formatAsync: namesTodo },
);
rendersPartial(
  "DialogueHistory partial as nothing without a history",
  "{{> DialogueHistory title='Below:' key='chat' }}",
  {},
  "",
);
rendersPartial(
  "SingleChatMessage partial",
  "{{> SingleChatMessage role='user' content='Hello' name='Maya' }}",
  {},
  "Maya: Hello",
);
rendersPartial(
  "JsonSchema partial",
  "{{> JsonSchema key='schema' }}",
  { schema: { type: "object" } },
  '```json\n{\n  "type": "object"\n}\n```',
);
rendersPartial(
  "JsonSchemaExampleJson partial",
  "{{> JsonSchemaExampleJson key='schema' property='default' }}",
  {
    schema: {
      type: "object",
      properties: { name: { type: "string", default: "Ama" } },
    },
  },
  '```json\n{\n  "name": "Ama"\n}\n```',
);
rendersPartial(
  "ThoughtsAndObservations partial",
  "{{> ThoughtsAndObservations }}",
  { thoughts: [{ thought: "Look it up", observation: "Found" }] },
  "Thought: Look it up\nObservation: Found",
);
rendersPartial(
  "ThoughtActionResult partial",
  "{{> ThoughtActionResult }}",
  {
    attributes: {
      stepsTaken: [{ thought: "Look it up", action: "search", result: "Found" }],
    },
  },
  "Thought: Look it up\nAction: search\nResult: Found",
  { format: thoughtTodo, formatAsync: thoughtTodo },
);

renders("a helper of its own", "{{shout name}}", { name: "ama" }, "AMA", {
  options: {
    helpers: [{ name: "shout", handler: (text: string) => text.toUpperCase() }],
  },
});
renders("a partial of its own", "{{> card name='Ama'}}", {}, "Name: Ama", {
  options: { partials: [{ name: "card", template: "Name: {{name}}" }] },
});

test("formatAsync waits for an async helper", async () => {
  const prompt = createPrompt<Input>(
    "text",
    "{{lookup1 id}}{{#if (lookup1 id)}}!{{/if}}",
    {
      helpers: [
        { name: "lookup1", handler: async (id: number) => `user ${id}` },
      ],
    },
  );
  assert.equal(await prompt.formatAsync({ id: 7 }), "user 7!");
});

test("formatAsync waits for async items in each", async () => {
  const prompt = createPrompt<Input>("text", "{{#each (rows)}}{{this}};{{/each}}", {
    helpers: [{ name: "rows", handler: async () => ["a", "b"] }],
  });
  assert.equal(await prompt.formatAsync({}), "a;b;");
});

test("A prompt's helpers and partials stay with that prompt", async () => {
  const own = createPrompt<Input>("text", "{{onlyHere}} {{> onlyHere}}", {
    helpers: [{ name: "onlyHere", handler: () => "helper" }],
    partials: [{ name: "onlyHere", template: "partial" }],
  });
  assert.equal(own.format({}), "helper partial");
  const other = createPrompt<Input>("text", "[{{onlyHere}}]");
  assert.equal(other.format({}), "[]");
  assert.throws(() => createPrompt<Input>("text", "{{> onlyHere}}").format({}));
});

test("registerHelpers and registerPartials reach every prompt", async () => {
  registerHelpers([
    { name: "surfaceUpper", handler: (text: string) => text.toUpperCase() },
  ]);
  registerPartials([{ name: "surfaceGreeting", template: "Hello {{name}}!" }]);
  const template = "{{> surfaceGreeting name='World'}} {{surfaceUpper 'hello'}}";
  for (const options of [{}, { noEscape: true }]) {
    const prompt = createPrompt<Input>("text", template, options);
    assert.equal(prompt.format({}), "Hello World! HELLO");
    assert.equal(await prompt.formatAsync({}), "Hello World! HELLO");
  }
});

test("registerHelper and registerPartial add to one prompt later", () => {
  const prompt = createPrompt<Input>("text", "{{late}} {{> later}}")
    .registerHelpers({ name: "late", handler: () => "helper" })
    .registerPartial({ name: "later", template: "partial" });
  assert.equal(prompt.format({}), "helper partial");
});

// ------------------------------------------------------------------ escaping

const risky = `<b>"Tom" & 'Ann'</b>`;
renders("HTML escaped by default", "{{x}}", { x: risky }, "&lt;b&gt;&quot;Tom&quot; &amp; &#x27;Ann&#x27;&lt;/b&gt;");
renders("a triple mustache as it is", "{{{x}}}", { x: risky }, risky);
renders("everything as it is with noEscape", "{{x}}", { x: risky }, risky, {
  options: { noEscape: true },
});
renders("a value that looks like a template as text", "{{x}}", { x: "{{y}}", y: "no" }, "{{y}}");
renders("an escaped template as text", utils.escapeTemplateString("Use {{name}} here"), { name: "Ama" }, "Use {{name}} here");

// -------------------------------------------------------------- text prompts

test("Text prompt messages are separated by a blank line", () => {
  const prompt = createPrompt<Input>("text", "One {{n}}")
    .addToPrompt("Two {{n}}")
    .addToPrompt("Three");
  assert.equal(prompt.format({ n: 1 }), "One 1\n\nTwo 1\n\nThree");
  assert.equal(prompt.format({ n: 1 }, "|"), "One 1|Two 1|Three");
});

test("formatAsync separates text the way format does", async () => {
  const prompt = createPrompt<Input>("text", "One").addToPrompt("Two");
  assert.equal(await prompt.formatAsync({}), "One\n\nTwo");
  assert.equal(await prompt.formatAsync({}, "|"), "One|Two");
});

test("createPrompt makes the kind of prompt it is asked for", () => {
  assert.equal(createPrompt() instanceof TextPrompt, true);
  assert.equal(createPrompt("text") instanceof TextPrompt, true);
  assert.equal(createPrompt("chat") instanceof ChatPrompt, true);
  assert.equal(createChatPrompt() instanceof ChatPrompt, true);
  assert.equal(new TextPrompt("a") instanceof BasePrompt, true);
  assert.equal(new TextPrompt("a").type, "text");
  assert.equal(new ChatPrompt("a").type, "chat");
});

test("Filters run before and after rendering, in order", async () => {
  const options = {
    preFilters: [(text: string) => text.replace("NAME", "{{name}}")],
    postFilters: [
      (text: string) => text.trim(),
      (text: string) => `${text}.`,
    ],
  };
  const textPrompt = createPrompt<Input>("text", " Hi NAME ", options);
  assert.equal(textPrompt.format({ name: "Ama" }), "Hi Ama.");
  assert.equal(await textPrompt.formatAsync({ name: "Ama" }), "Hi Ama.");
  const chatPrompt = createChatPrompt<Input>(" Hi NAME ", options);
  const expected = [{ role: "system", content: "Hi Ama." }];
  assert.deepEqual(chatPrompt.format({ name: "Ama" }), expected);
  assert.deepEqual(await chatPrompt.formatAsync({ name: "Ama" }), expected);
});

test("A renderer of one's own replaces Handlebars in format", () => {
  const prompt = createPrompt<Input>("text", "Hi $name", {
    replaceTemplateString: (template: string, values: Input) =>
      template.replace("$name", String(values.name)),
  });
  assert.equal(prompt.format({ name: "Ama" }), "Hi Ama");
});

// -------------------------------------------------------------- chat prompts

type ChatInput = {
  name: string;
  history?: IChatMessages;
};

async function chatRenders(
  prompt: ChatPrompt<ChatInput>,
  input: ChatInput,
  expected: unknown[],
) {
  // A field that is undefined is a field that isn't sent.
  const sent = (messages: IChatMessages): unknown =>
    JSON.parse(JSON.stringify(messages));
  assert.deepEqual(sent(prompt.format(input)), expected);
  assert.deepEqual(sent(await prompt.formatAsync(input)), expected);
}

const image = {
  type: "image_url",
  image_url: { url: "https://example.com/{{name}}.png" },
};

test("A chat prompt renders every kind of message", async () => {
  const prompt = createChatPrompt<ChatInput>("You help {{name}}.")
    .addUserMessage("I am {{name}}", "ama")
    .addAssistantMessage("Hello {{name}}")
    .addUserMessage([{ type: "text", text: "See {{name}}" }, image])
    .addFunctionCallMessage({
      id: "call_1",
      name: "lookup",
      arguments: '{"who":"{{name}}"}',
    })
    .addFunctionMessage("found {{name}}", "lookup", "call_1")
    .addSystemMessage("Bye {{name}}");
  await chatRenders(prompt, { name: "Ama" }, [
    { role: "system", content: "You help Ama." },
    { role: "user", content: "I am Ama", name: "ama" },
    { role: "assistant", content: "Hello Ama" },
    { role: "user", content: [{ type: "text", text: "See Ama" }, image] },
    {
      role: "function_call",
      content: null,
      function_call: {
        id: "call_1",
        name: "lookup",
        arguments: '{"who":"{{name}}"}',
      },
    },
    { role: "function", content: "found Ama", name: "lookup", id: "call_1" },
    { role: "system", content: "Bye Ama" },
  ]);
});

test("addToPrompt adds a message for each role", async () => {
  const prompt = createChatPrompt<ChatInput>()
    .addToPrompt("s", "system")
    .addToPrompt("u", "user", "ama")
    .addToPrompt("a", "assistant")
    .addToPrompt('{"id":1}', "function_call", "lookup")
    .addToPrompt("done", "function", "lookup");
  await chatRenders(prompt, { name: "Ama" }, [
    { role: "system", content: "s" },
    { role: "user", content: "u", name: "ama" },
    { role: "assistant", content: "a" },
    {
      role: "function_call",
      content: null,
      function_call: { name: "lookup", arguments: '{"id":1}' },
    },
    { role: "function", content: "done", name: "lookup" },
  ]);
});

const modelTodo = "a message with the role \"model\", which the types allow, is dropped without a word";

test("addToPrompt keeps a message from the model", { todo: modelTodo }, () => {
  const prompt = createChatPrompt<ChatInput>().addToPrompt("a", "model");
  assert.equal(prompt.messages.length, 1);
});

test("addFromHistory keeps a message from the model", { todo: modelTodo }, () => {
  const prompt = createChatPrompt<ChatInput>().addFromHistory([
    { role: "model", content: "a" },
  ]);
  assert.equal(prompt.messages.length, 1);
});

const history: IChatMessages = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "Hi {{name}}", name: "kofi" },
  { role: "assistant", content: "Hello" },
  {
    role: "function_call",
    content: null,
    function_call: { id: "call_1", name: "lookup", arguments: "{}" },
  },
  { role: "function", content: "found", name: "lookup", id: "call_1" },
];

test("addFromHistory adds each message in order", async () => {
  await chatRenders(
    createChatPrompt<ChatInput>("Start.").addFromHistory(history),
    { name: "Ama" },
    [
      { role: "system", content: "Start." },
      { role: "system", content: "Be brief." },
      { role: "user", content: "Hi Ama", name: "kofi" },
      ...history.slice(2),
    ],
  );
});

// A tool result is recorded output: a page, a file, an API's answer. Braces in
// it are part of that text, whatever the prompt's own variables are called.
for (const [what, content] of [
  ["a variable the input has", "Write {{name}} here"],
  ["a variable the input lacks", "Write {{nobody}} here"],
  ["a tag that never closes", "Open with {{#if name}}"],
  ["a partial that doesn't exist", "Use {{> nope}}"],
  ["triple braces", "Raw {{{name}}}"],
  ["nothing in it", ""],
] satisfies [string, string][]) {
  test(`addFromHistory sends a tool result with ${what} as it was recorded`, async () => {
    const recorded: IChatMessages = [
      ...history.slice(3, 4),
      { role: "function", content, name: "lookup", id: "call_1" },
    ];
    for (const options of [undefined, { validateInput: "strict" }] as const) {
      await chatRenders(
        createChatPrompt<ChatInput>(undefined, options).addFromHistory(recorded),
        { name: "Ama" },
        recorded,
      );
    }
  });
}

test("A history placeholder puts the conversation in its place, unrendered", async () => {
  const prompt = createChatPrompt<ChatInput>("Start.")
    .addChatHistoryPlaceholder("history")
    .addUserMessage("Go on, {{name}}");
  await chatRenders(prompt, { name: "Ama", history: history.slice(0, 4) }, [
    { role: "system", content: "Start." },
    ...history.slice(0, 4),
    { role: "user", content: "Go on, Ama" },
  ]);
  await chatRenders(prompt, { name: "Ama" }, [
    { role: "system", content: "Start." },
    { role: "user", content: "Go on, Ama" },
  ]);
});

test(
  "A history placeholder keeps the id that ties a tool result to its call",
  { todo: "the id of a function message is dropped, so the next request has no tool_call_id" },
  async () => {
    await chatRenders(
      createChatPrompt<ChatInput>().addChatHistoryPlaceholder("history"),
      { name: "Ama", history },
      history,
    );
  },
);

test("A history placeholder can name the user", async () => {
  await chatRenders(
    createChatPrompt<ChatInput>().addChatHistoryPlaceholder("history", {
      user: "maya",
    }),
    { name: "Ama", history: [{ role: "user", content: "Hi" }] },
    [{ role: "user", content: "Hi", name: "maya" }],
  );
});

test("A message placeholder renders like any other message", async () => {
  const prompt = createChatPrompt<ChatInput>()
    .addMessagePlaceholder(`It's {{name}}, "ok"`)
    .addMessagePlaceholder("Hello {{name}}", "assistant")
    .addMessagePlaceholder("Hi", "user", "ama");
  await chatRenders(prompt, { name: "Ama" }, [
    { role: "user", content: `It's Ama, "ok"` },
    { role: "assistant", content: "Hello Ama" },
    { role: "user", content: "Hi", name: "ama" },
  ]);
});

test("allowUnsafeUserTemplate false sends a user's braces as text", async () => {
  const prompt = createChatPrompt<ChatInput>("Help {{name}}.", {
    allowUnsafeUserTemplate: false,
  })
    .addUserMessage("Print {{name}} {{#if}}")
    .addUserMessage([{ type: "text", text: "And {{name}}" }]);
  await chatRenders(prompt, { name: "Ama" }, [
    { role: "system", content: "Help Ama." },
    { role: "user", content: "Print {{name}} {{#if}}" },
    { role: "user", content: [{ type: "text", text: "And {{name}}" }] },
  ]);
});

test("A chat prompt escapes and noEscape turns that off", async () => {
  await chatRenders(createChatPrompt<ChatInput>("{{name}}"), { name: "O'B" }, [
    { role: "system", content: "O&#x27;B" },
  ]);
  await chatRenders(
    createChatPrompt<ChatInput>("{{name}}", { noEscape: true }),
    { name: "O'B" },
    [{ role: "system", content: "O'B" }],
  );
});

test("Formatting changes neither the prompt nor the input", async () => {
  const prompt = createChatPrompt<ChatInput>("Hi {{name}}")
    .addChatHistoryPlaceholder("history")
    .addUserMessage([{ type: "text", text: "{{name}}" }]);
  const input = { name: "Ama", history };
  const before = structuredClone({ input, messages: prompt.messages });
  const first = prompt.format(input);
  await prompt.formatAsync(input);
  assert.deepEqual({ input, messages: prompt.messages }, before);
  assert.deepEqual(prompt.format(input), first);
});

test("One prompt can format for two callers at once", async () => {
  const prompt = createPrompt<Input>("text", "{{slow name}}", {
    helpers: [
      {
        name: "slow",
        handler: async (name: string) => {
          await new Promise((resolve) => setTimeout(resolve, name.length));
          return name;
        },
      },
    ],
  });
  const names = ["aaaaaaaaaa", "bb", "ccccc"];
  assert.deepEqual(
    await Promise.all(names.map((name) => prompt.formatAsync({ name }))),
    names,
  );
});

test("Two prompts with a helper of the same name don't mix", async () => {
  const make = (who: string, delay: number) =>
    createPrompt<Input>("text", "{{pause}}{{who}}", {
      helpers: [
        {
          name: "pause",
          handler: async () => {
            await new Promise((resolve) => setTimeout(resolve, delay));
            return "";
          },
        },
        { name: "who", handler: () => who },
      ],
    });
  assert.deepEqual(
    await Promise.all([
      make("first", 20).formatAsync({}),
      make("second", 5).formatAsync({}),
    ]),
    ["first", "second"],
  );
});

// ---------------------------------------------------------------- validation

test("validate lists each missing variable and helper", async () => {
  const prompt = createChatPrompt<Input>("{{name}} {{user.age}} {{#if ok}}{{/if}}")
    .addUserMessage("{{unknownHelper name}} {{#each items}}{{this}}{{/each}}");
  const { code, category, context } = await failureOf(() =>
    prompt.validate({ ok: true }),
  );
  assert.equal(code, "prompt.missing_template_variable");
  assert.equal(category, "prompt");
  const list = (value: unknown) => (Array.isArray(value) ? [...value].sort() : value);
  assert.deepEqual(list(context.missingVariables), ["items", "name", "user.age"]);
  assert.deepEqual(list(context.missingHelpers), ["unknownHelper"]);
});

test("validate accepts complete input, zero and empty values included", () => {
  const prompt = createChatPrompt<Input>("{{a}}{{b}}{{c}}");
  assert.equal(prompt.validate({ a: 0, b: "", c: false }), undefined);
});

test("validate knows built-in, own and global helpers", () => {
  const prompt = createPrompt<Input>(
    "text",
    "{{join a}}{{mine a}}{{#eq a 'x'}}{{/eq}}",
    { helpers: [{ name: "mine", handler: () => "" }] },
  );
  assert.equal(prompt.validate({ a: "x" }), undefined);
});

test("Strict validation stops format and formatAsync", async () => {
  const prompt = createChatPrompt<Input>("Hello {{name}}", {
    validateInput: "strict",
  });
  for (const render of [() => prompt.format({}), () => prompt.formatAsync({})]) {
    const { code, context } = await failureOf(render);
    assert.equal(code, "prompt.missing_template_variable");
    assert.deepEqual(context.missingVariables, ["name"]);
  }
  assert.deepEqual(prompt.format({ name: "Ama" }), [
    { role: "system", content: "Hello Ama" },
  ]);
});

test("Warn validation warns and still renders", async () => {
  const prompt = createPrompt<Input>("text", "Hello {{name}}", {
    validateInput: "warn",
  });
  const { value, warnings } = await capturedWarnings(() => prompt.format({}));
  assert.equal(value, "Hello ");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message.includes("name"), true);
});

test("Validation is off unless asked for", async () => {
  const prompt = createPrompt<Input>("text", "Hello {{name}}");
  const { value, warnings } = await capturedWarnings(() => prompt.format({}));
  assert.equal(value, "Hello ");
  assert.deepEqual(warnings, []);
});

test("Formatting without an input object is a typed error", async () => {
  const prompts = [createPrompt<Input>("text", "a"), createChatPrompt<Input>("a")];
  for (const prompt of prompts) {
    const { code, category } = await failureOf(() =>
      // @ts-expect-error the input is required
      prompt.format(undefined),
    );
    assert.equal(code, "prompt.missing_input");
    assert.equal(category, "prompt");
  }
});

test("A prompt class of one's own renders through the base class", () => {
  class Shouting<I extends Record<string, unknown>> extends BasePrompt<I> {
    readonly type = "text";
    format(values: I): string {
      return String(super.format(values)).toUpperCase();
    }
  }
  assert.equal(new Shouting<Input>("hi {{name}}").format({ name: "ama" }), "HI AMA");
});

test("getReplacements gives a template the input under both its names", () => {
  const prompt = createPrompt<Input>("text", "");
  assert.deepEqual(prompt.getReplacements({ input: "Hi", name: "Ama" }), {
    input: "Hi",
    _input: "Hi",
    name: "Ama",
  });
  assert.deepEqual(prompt.getReplacements({ name: "Ama" }), {
    input: "",
    _input: "",
    name: "Ama",
  });
});

test("runPromptFilter passes text through each filter in order", () => {
  const prompt = createPrompt<Input>("text", "");
  const values = { name: "Ama" };
  assert.equal(
    prompt.runPromptFilter(
      "hi",
      [(text, given) => `${text} ${given.name}`, (text) => text.toUpperCase()],
      values,
    ),
    "HI AMA",
  );
  assert.equal(prompt.runPromptFilter("hi", [], values), "hi");
});

// Last, because today it breaks the built-in for the rest of the process.
test(
  "A prompt's own helper doesn't take a built-in away from other prompts",
  { todo: "after one render the built-in of the same name is unregistered everywhere, and every other prompt that uses it throws" },
  () => {
    const own = createPrompt<Input>("text", "{{join items}}", {
      helpers: [
        { name: "join", handler: (items: string[]) => items.join("+") },
      ],
    });
    assert.equal(own.format({ items: ["a", "b"] }), "a+b");
    const other = createPrompt<Input>("text", "{{join items}}");
    assert.equal(other.format({ items: ["a", "b"] }), "a, b");
  },
);
