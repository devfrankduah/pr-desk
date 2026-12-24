import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPrompt,
  defineSchema,
  guards,
  registerHelpers,
  registerPartials,
  useLlm,
  utils,
} from "llm-exe";
import type { IChatMessages } from "llm-exe";
import {
  anthropicReply,
  failureOf,
  thrownBy,
  withWire,
} from "./_support.ts";

// ------------------------------------------------------------------ assert

test("assert lets every value through but missing and false ones", () => {
  for (const value of [true, 0, "", Number.NaN, {}, []]) {
    assert.equal(utils.assert(value, "refused"), undefined);
  }
});

for (const value of [undefined, null, false]) {
  test(`assert refuses ${value}`, async () => {
    const own = new RangeError("own error");
    const messages = await Promise.all(
      [undefined, "a message", own].map((message) =>
        thrownBy(() => utils.assert(value, message)),
      ),
    );
    assert.deepEqual(messages.map(String), [
      "Error: Assertion error",
      "Error: a message",
      "RangeError: own error",
    ]);
    assert.equal(messages[2], own);
  });
}

// ---------------------------------------------------- asyncCallWithTimeout

const settleAfter = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

test("asyncCallWithTimeout returns a result that is in time", async () => {
  const controller = new AbortController();
  assert.equal(
    await utils.asyncCallWithTimeout(settleAfter(5, "done"), 200, controller),
    "done",
  );
  assert.equal(controller.signal.aborted, false);
  assert.equal(await utils.asyncCallWithTimeout(Promise.resolve(0)), 0);
});

test("asyncCallWithTimeout gives up and aborts the work", async () => {
  const controller = new AbortController();
  const { code, context } = await failureOf(() =>
    utils.asyncCallWithTimeout(settleAfter(200, "late"), 10, controller),
  );
  assert.equal(code, "request.timeout");
  assert.equal(context.timeout, 10);
  assert.equal(controller.signal.aborted, true);
});

test("asyncCallWithTimeout passes the work's own error on", async () => {
  const cause = new Error("broken");
  assert.equal(
    await thrownBy(() =>
      utils.asyncCallWithTimeout(Promise.reject(cause), 200),
    ),
    cause,
  );
});

// ------------------------------------------------------------ json helpers

const parsed: [string, unknown, unknown, string?][] = [
  ["an object", '{"a":1}', { a: 1 }],
  ["an array", "[1,2]", [1, 2]],
  ["an object with space around it", '  {"a":1}\n', { a: 1 }],
  ["a json fence", '```json\n{"a":1}\n```', { a: 1 }],
  [
    "a json fence after a blank line",
    '\n```json\n{"a":1}\n```',
    { a: 1 },
    "white space before the fence shifts the cut, so valid JSON becomes {}",
  ],
  ["a value that is parsed already", { a: 1 }, { a: 1 }],
  ["broken JSON", '{"a":', {}],
  ["prose", "no JSON here", {}],
  ["a number", "7", {}],
  ["the word null", "null", {}],
  ["nothing", undefined, {}],
  ["an empty text", "", {}],
];
for (const [label, input, expected, todo] of parsed) {
  test(`maybeParseJSON reads ${label}`, { todo: todo ?? false }, () => {
    assert.deepEqual(utils.maybeParseJSON(input), expected);
  });
}

test("maybeStringifyJSON writes objects and leaves text alone", () => {
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(utils.maybeStringifyJSON({ a: [1] }), '{"a":[1]}');
  assert.equal(utils.maybeStringifyJSON([1, "b"]), '[1,"b"]');
  assert.equal(utils.maybeStringifyJSON("text"), "text");
  assert.equal(utils.maybeStringifyJSON('{"a":1}'), '{"a":1}');
  assert.equal(utils.maybeStringifyJSON(loop), "");
});

for (const [text, expected] of [
  ['{"a":1}', true],
  ["[1]", true],
  [' {"a":1} ', true],
  ["{}", true],
  ["{a:1}", false],
  ["[hello]", false],
  ['"text"', false],
  ["7", false],
  ["null", false],
  ["", false],
] as const) {
  test(`isObjectStringified(${JSON.stringify(text)}) is ${expected}`, () => {
    assert.equal(utils.isObjectStringified(text), expected);
  });
}

// ------------------------------------------------------------------ schema

test("defineSchema closes the schema to unknown properties", () => {
  const schema = defineSchema({
    type: "object",
    properties: { name: { type: "string" } },
  });
  assert.deepEqual(schema, {
    type: "object",
    properties: { name: { type: "string" } },
    additionalProperties: false,
  });
  assert.equal(utils.defineSchema, defineSchema);
});

const person = {
  type: "object",
  properties: {
    name: { type: "string" },
    age: { type: "integer" },
    member: { type: "boolean" },
    plan: { type: "string", default: "free" },
    tags: {
      type: "array",
      items: { type: "object", properties: { id: { type: "number" } } },
    },
    note: { type: ["null", "string"] },
  },
};
const filtered: [string, unknown, unknown][] = [
  [
    "drops unknown keys at every level",
    { name: "Ama", x: 1, tags: [{ id: 1, y: 2 }] },
    { name: "Ama", plan: "free", tags: [{ id: 1 }] },
  ],
  [
    "turns numbers and booleans written as text into values",
    { age: "36", member: " TRUE ", tags: [{ id: "1.5" }] },
    { age: 36, member: true, plan: "free", tags: [{ id: 1.5 }] },
  ],
  [
    "keeps values that only look empty",
    { name: "", age: 0, member: false, plan: "", tags: [], note: null },
    { name: "", age: 0, member: false, plan: "", tags: [], note: null },
  ],
  [
    "leaves a value of another type for validation to refuse",
    { member: "perhaps", tags: "none" },
    { member: "perhaps", plan: "free", tags: "none" },
  ],
  ["returns null as null", null, null],
  ["returns undefined as undefined", undefined, undefined],
];
for (const [label, doc, expected] of filtered) {
  test(`filterObjectOnSchema ${label}`, () => {
    const before = structuredClone(doc);
    assert.deepEqual(utils.filterObjectOnSchema(person, doc), expected);
    assert.deepEqual(doc, before);
  });
}

// --------------------------------------------------- guessProviderFromModel

for (const [model, provider, todo] of [
  ["gpt-4o-mini", "openai"],
  ["GPT-6", "openai"],
  ["chatgpt-4o-latest", "openai"],
  ["o1", "openai"],
  ["o1-pro", "openai"],
  ["o3-mini", "openai"],
  ["o3", "openai", "o3 ships as openai.o3 but is reported as unsupported"],
  ["o4-mini", "openai", "o4-mini ships as openai.o4-mini but is reported as unsupported"],
  ["claude-sonnet-5", "anthropic"],
  ["anthropic.claude-3-5-sonnet-20241022-v2:0", "bedrock:anthropic"],
  ["grok-4", "xai"],
] satisfies [string, string, string?][]) {
  test(`guessProviderFromModel knows ${model}`, { todo: todo ?? false }, () => {
    assert.equal(utils.guessProviderFromModel({ model }), provider);
  });
}

test("guessProviderFromModel refuses a model it doesn't know", async () => {
  const { code, context } = await failureOf(() =>
    utils.guessProviderFromModel({ model: "acme-1" }),
  );
  assert.equal(code, "configuration.invalid_provider");
  assert.equal(context.model, "acme-1");
});

// --------------------------------------------------------------- templates

test("Helpers and partials can be written as plain objects", async () => {
  const shout = (text: string) => text.toUpperCase();
  const helpers = utils.importHelpers({ shout });
  const partials = utils.importPartials({ sign: "Yours, {{shout name}}" });
  assert.deepEqual(helpers, [{ name: "shout", handler: shout }]);
  assert.deepEqual(partials, [
    { name: "sign", template: "Yours, {{shout name}}" },
  ]);
  const prompt = createPrompt<{ name: string }>("text", "Hi. {{> sign}}", {
    helpers,
    partials,
  });
  assert.equal(prompt.format({ name: "Ama" }), "Hi. Yours, AMA");
  assert.equal(await prompt.formatAsync({ name: "Ama" }), "Hi. Yours, AMA");
});

test("Helpers and partials registered through utils reach every prompt", async () => {
  utils.registerHelpers([
    { name: "utilsTwice", handler: (text: string) => text + text },
  ]);
  utils.registerPartials([
    { name: "utilsGreeting", template: "Hello {{utilsTwice name}}!" },
  ]);
  const prompt = createPrompt<{ name: string }>("text", "{{> utilsGreeting}}");
  assert.equal(prompt.format({ name: "Yo" }), "Hello YoYo!");
  assert.equal(await prompt.formatAsync({ name: "Yo" }), "Hello YoYo!");
  assert.equal(utils.registerHelpers, registerHelpers);
  assert.equal(utils.registerPartials, registerPartials);
});

const templates: [string, string, Record<string, unknown>, string][] = [
  ["plain text", "Hello", {}, "Hello"],
  ["a value", "Hello {{name}}", { name: "Ama" }, "Hello Ama"],
  ["a nested value", "{{user.name}}", { user: { name: "Ama" } }, "Ama"],
  ["a missing value", "[{{name}}]", {}, "[]"],
  ["zero", "{{count}} left", { count: 0 }, "0 left"],
  ["a list", "{{#each items}}{{this}},{{/each}}", { items: [1, 2] }, "1,2,"],
  ["a condition", "{{#if ok}}yes{{else}}no{{/if}}", { ok: false }, "no"],
];
for (const [label, template, values, expected] of templates) {
  test(`replaceTemplateString renders ${label}`, async () => {
    assert.equal(utils.replaceTemplateString(template, values), expected);
    assert.equal(
      await utils.replaceTemplateStringAsync(template, values),
      expected,
    );
  });
}

test("replaceTemplateString takes its own helpers and partials", async () => {
  const options = {
    helpers: utils.importHelpers({ loud: (text: string) => `${text}!` }),
    partials: utils.importPartials({ line: "{{loud name}}" }),
  };
  const values = { name: "Ama" };
  assert.equal(
    utils.replaceTemplateString("{{> line}}", values, options),
    "Ama!",
  );
  assert.equal(
    await utils.replaceTemplateStringAsync("{{> line}}", values, options),
    "Ama!",
  );
});

test("replaceTemplateStringAsync waits for async helpers", async () => {
  const helpers = utils.importHelpers({
    lookUp: async (id: string) => settleAfter(5, `#${id}`),
  });
  assert.equal(
    await utils.replaceTemplateStringAsync(
      "See {{lookUp id}}",
      { id: "7" },
      { helpers },
    ),
    "See #7",
  );
});

test("escapeTemplateString makes user text inert in a template", async () => {
  const hostile = "{{name}} {{{name}}} {{#if name}}x{{/if}} {single}";
  const escaped = utils.escapeTemplateString(hostile);
  const values = { name: "secret" };
  assert.equal(utils.replaceTemplateString(escaped, values), hostile);
  assert.equal(
    await utils.replaceTemplateStringAsync(escaped, values),
    hostile,
  );
  assert.equal(utils.escapeTemplateString("plain"), "plain");
});

// ------------------------------------------------------------------ guards

const text = { type: "text", text: "Hi" } as const;
const call = {
  type: "function_use",
  name: "lookUp",
  input: { id: 7 },
  functionId: "call_1",
} as const;

const contentGuards: [string, unknown, boolean, boolean][] = [
  ["a text part", text, true, false],
  ["a tool call", call, false, true],
  ["a call without an id", { type: "function_use", name: "a" }, false, false],
  ["a text part without text", { type: "text" }, false, false],
  ["text", "Hi", false, false],
  ["null", null, false, false],
  ["undefined", undefined, false, false],
];
for (const [label, part, isText, isCall] of contentGuards) {
  test(`Content guards on ${label}`, () => {
    assert.equal(guards.isOutputResultContentText(part), isText);
    assert.equal(guards.isFunctionCall(part), isCall);
    assert.equal(guards.isToolCall(part), isCall);
  });
}

const listGuards: [string, unknown, boolean][] = [
  ["text and a call", [text, call], true],
  ["text only", [text], false],
  ["an empty list", [], false],
  ["a bare call", call, false],
  ["text", "Hi", false],
  ["null", null, false],
];
for (const [label, content, expected] of listGuards) {
  test(`hasFunctionCall and hasToolCall on ${label}`, () => {
    assert.equal(guards.hasFunctionCall(content), expected);
    assert.equal(guards.hasToolCall(content), expected);
  });
}

test("Guards tell the parts of a real reply apart", async () => {
  await withWire(
    [
      anthropicReply(
        [
          { type: "text", text: "Let me check." },
          { type: "tool_use", id: "call_1", name: "lookUp", input: { id: 7 } },
        ],
        "tool_use",
      ),
    ],
    async () => {
      const output = await useLlm("anthropic.claude-sonnet-4-6").call("Hi");
      const result = output.getResult();
      assert.equal(guards.isOutputResult(result), true);
      assert.equal(guards.isOutputResult(output), false);
      assert.equal(guards.hasFunctionCall(result.content), true);
      assert.deepEqual(
        result.content.map((part) =>
          guards.isFunctionCall(part)
            ? part.name
            : guards.isOutputResultContentText(part)
              ? part.text
              : "neither",
        ),
        ["Let me check.", "lookUp"],
      );
    },
  );
});

for (const [label, value] of [
  ["null", null],
  ["text", "Hi"],
  ["an object without content", { id: "1", stopReason: "stop" }],
  ["an object whose content is text", { id: "1", stopReason: "stop", content: "Hi" }],
] as const) {
  test(`isOutputResult says no to ${label}`, () => {
    assert.equal(guards.isOutputResult(value), false);
  });
}

test("Message guards sort a history by role", () => {
  const history: IChatMessages = [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello" },
    { role: "model", content: "Hello from Gemini" },
    {
      role: "function_call",
      content: null,
      function_call: { name: "lookUp", arguments: "{}" },
    },
    { role: "function", name: "lookUp", content: "{}" },
  ];
  const roles = (keep: (message: IChatMessages[number]) => boolean) =>
    history.filter(keep).map(({ role }) => role);
  assert.deepEqual(roles(guards.isSystemMessage), ["system"]);
  assert.deepEqual(roles(guards.isUserMessage), ["user"]);
  assert.deepEqual(roles(guards.isAssistantMessage), ["assistant", "model"]);
});
