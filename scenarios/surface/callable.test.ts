import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createCallableExecutor,
  createChatPrompt,
  createCoreExecutor,
  createLlmExecutor,
  createParser,
  useExecutors,
  useLlm,
} from "llm-exe";
import { failureOf, thrownBy } from "./_support.ts";

// callFunction is typed for text, and JSON.parse is how an app turns a model's
// arguments into the object a handler wants.
const parsed = (value: object) => JSON.parse(JSON.stringify(value));

const lookUpSchema = JSON.stringify({
  type: "object",
  properties: { query: { type: "string" } },
  required: ["query"],
});

const lookUp = () =>
  createCallableExecutor({
    name: "lookUp",
    description: "Look something up",
    input: lookUpSchema,
    handler: async (input: { query: string }) => ({
      hits: [`Result for: ${input.query}`],
    }),
  });

const deleteUser = () =>
  createCallableExecutor({
    name: "deleteUser",
    description: "Delete a user account",
    input: "{}",
    handler: async (input: { userId: string }) => input.userId,
    visibilityHandler: (_input, _context, attributes) =>
      attributes?.role === "admin",
  });

const sendEmail = () =>
  createCallableExecutor({
    name: "sendEmail",
    description: "Send an email",
    input: "{}",
    handler: async (input: { to: string }) => `sent to ${input.to}`,
    validateInput: async (input) =>
      input.to
        ? { result: true, attributes: { checked: true } }
        : { result: false, attributes: { error: "Missing 'to' field" } },
  });

// ------------------------------------------------------------ one callable

test("A callable keeps its description and defaults", () => {
  const callable = lookUp();
  assert.deepEqual(
    {
      name: callable.name,
      key: callable.key,
      description: callable.description,
      input: callable.input,
      parameters: callable.parameters,
      attributes: callable.attributes,
    },
    {
      name: "lookUp",
      key: "lookUp",
      description: "Look something up",
      input: lookUpSchema,
      parameters: {},
      attributes: {},
    },
  );
});

test("A callable keeps its own key, parameters and attributes", () => {
  const callable = createCallableExecutor({
    name: "lookUp",
    key: "look-up-v2",
    description: "Look something up",
    input: "{}",
    parameters: { limit: 5 },
    attributes: { cost: "low" },
    handler: async () => "ok",
  });
  assert.equal(callable.key, "look-up-v2");
  assert.deepEqual(callable.parameters, { limit: 5 });
  assert.deepEqual(callable.attributes, { cost: "low" });
});

test("A function handler receives the input", async () => {
  assert.deepEqual(await lookUp().execute({ query: "llm-exe docs" }), {
    result: { hits: ["Result for: llm-exe docs"] },
    attributes: {},
  });
});

test("A synchronous handler works like an async one", async () => {
  const callable = createCallableExecutor({
    name: "add",
    description: "Add",
    input: "{}",
    handler: (input: { a: number; b: number }) => input.a + input.b,
  });
  assert.deepEqual(await callable.execute({ a: 2, b: 3 }), {
    result: 5,
    attributes: {},
  });
});

test("A core executor can be the handler", async () => {
  const callable = createCallableExecutor({
    name: "shout",
    description: "Shout",
    input: "{}",
    handler: createCoreExecutor((input: { text: string }) =>
      input.text.toUpperCase(),
    ),
  });
  assert.deepEqual(await callable.execute({ text: "hi" }), {
    result: "HI",
    attributes: {},
  });
});

test("An llm executor can be the handler", async () => {
  const callable = createCallableExecutor({
    name: "count",
    description: "Count",
    input: "{}",
    handler: createLlmExecutor({
      llm: useLlm("openai.chat-mock.v1", { mockResponse: '["a", "b"]' }),
      prompt: createChatPrompt<{ input: string }>("List: {{input}}"),
      parser: createParser("json", {
        schema: { type: "array", items: { type: "string" } },
      }),
    }),
  });
  assert.deepEqual(await callable.execute({ input: "letters" }), {
    result: ["a", "b"],
    attributes: {},
  });
});

const handlerResults: [string, unknown, unknown][] = [
  ["false", false, false],
  ["zero", 0, 0],
  ["empty text", "", ""],
  ["null", null, null],
  ["an array", [1, 2], [1, 2]],
  ["an object", { ok: true }, { ok: true }],
];
for (const [label, returned, result] of handlerResults) {
  test(`A handler returning ${label} keeps the value`, async () => {
    const callable = createCallableExecutor({
      name: "give",
      description: "Give",
      input: "{}",
      handler: async () => returned,
    });
    const answer = await callable.execute({});
    assert.deepEqual(answer.result, result);
  });
}

test("A handler can return its own result and attributes", async () => {
  const callable = createCallableExecutor({
    name: "give",
    description: "Give",
    input: "{}",
    handler: async () => ({ result: "done", attributes: { took: 12 } }),
  });
  assert.deepEqual(await callable.execute({}), {
    result: "done",
    attributes: { took: 12 },
  });
});

test(
  "Configured attributes come back with the result",
  { todo: "The attributes option is stored and never returned" },
  async () => {
    const callable = createCallableExecutor({
      name: "give",
      description: "Give",
      input: "{}",
      attributes: { cost: "low" },
      handler: async () => "done",
    });
    assert.deepEqual(await callable.execute({}), {
      result: "done",
      attributes: { cost: "low" },
    });
  },
);

test("A failing handler rejects execute with its own error", async () => {
  const cause = new Error("disk full");
  const callable = createCallableExecutor({
    name: "save",
    description: "Save",
    input: "{}",
    handler: async () => {
      throw cause;
    },
  });
  assert.equal(await thrownBy(() => callable.execute({})), cause);
});

for (const [label, handler] of [
  ["missing", undefined],
  ["text", "lookUp"],
  ["a plain object", {}],
] as const) {
  test(`A handler that is ${label} is refused`, async () => {
    const failure = await failureOf(() =>
      createCallableExecutor({
        name: "broken",
        description: "Broken",
        input: "{}",
        // @ts-expect-error a handler must be a function or an executor
        handler,
      }),
    );
    assert.equal(failure.code, "callable.invalid_handler");
    assert.equal(failure.category, "callable");
  });
}

// -------------------------------------------------- validation, visibility

test("Input is valid when there is no validator", async () => {
  assert.deepEqual(await lookUp().validateInput({ query: "" }), {
    result: true,
    attributes: {},
  });
});

test("A validator's answer is returned as is", async () => {
  assert.deepEqual(await sendEmail().validateInput({ to: "a@b.co" }), {
    result: true,
    attributes: { checked: true },
  });
});

test("A validator receives the input", async () => {
  const seen: unknown[] = [];
  const callable = createCallableExecutor({
    name: "watch",
    description: "Watch",
    input: "{}",
    handler: async (input: { a: number }) => input.a,
    validateInput: async (input) => {
      seen.push(input);
      return { result: true, attributes: {} };
    },
  });
  await callable.validateInput({ a: 1 });
  assert.deepEqual(seen, [{ a: 1 }]);
});

test("A validator that throws counts as invalid", async () => {
  const callable = createCallableExecutor({
    name: "watch",
    description: "Watch",
    input: "{}",
    handler: async () => "ok",
    validateInput: async () => {
      throw new Error("Bad address");
    },
  });
  assert.deepEqual(await callable.validateInput({}), {
    result: false,
    attributes: { error: "Bad address" },
  });
});

test("A callable is visible unless its handler says no", () => {
  assert.equal(lookUp().visibilityHandler({}, {}), true);
  assert.equal(deleteUser().visibilityHandler({}, { role: "admin" }), true);
  assert.equal(deleteUser().visibilityHandler({}, { role: "guest" }), false);
});

// ------------------------------------------------------------- useExecutors

test("A group finds its functions by name", () => {
  const search = lookUp();
  const group = useExecutors([search, sendEmail()]);
  assert.equal(group.hasFunction("lookUp"), true);
  assert.equal(group.hasFunction("nope"), false);
  assert.equal(group.hasFunction("toString"), false);
  assert.equal(group.getFunction("lookUp"), search);
  assert.equal(group.getFunction("nope"), undefined);
  assert.deepEqual(
    group.getFunctions().map(({ name }) => name),
    ["lookUp", "sendEmail"],
  );
});

test("Plain option objects become callables", async () => {
  const group = useExecutors([
    {
      name: "add",
      description: "Add",
      input: "{}",
      handler: async (input: { a: number }) => input.a + 1,
    },
  ]);
  assert.deepEqual(await group.callFunction("add", parsed({ a: 1 })), {
    result: 2,
    attributes: {},
  });
});

test("Changing the listed functions leaves the group alone", () => {
  const group = useExecutors([lookUp()]);
  group.getFunctions().pop();
  assert.equal(group.hasFunction("lookUp"), true);
  assert.equal(group.handlers.length, 1);
});

test("Only the functions visible to this caller are listed", () => {
  const group = useExecutors([lookUp(), deleteUser()]);
  const names = (attributes?: Record<string, unknown>) =>
    group.getVisibleFunctions({}, attributes).map(({ name }) => name);
  assert.deepEqual(names({ role: "admin" }), ["lookUp", "deleteUser"]);
  assert.deepEqual(names({ role: "guest" }), ["lookUp"]);
  assert.deepEqual(names(), ["lookUp"]);
});

test("callFunction runs the named function with an object", async () => {
  const group = useExecutors([lookUp(), sendEmail()]);
  assert.deepEqual(
    await group.callFunction("sendEmail", parsed({ to: "a@b.co" })),
    { result: "sent to a@b.co", attributes: {} },
  );
});

test("callFunction tells the model when its JSON is broken", async () => {
  const answer: unknown = await useExecutors([lookUp()]).callFunction("lookUp", '{"id":');
  assert.equal(typeof answer, "string");
  assert.match(String(answer), /\(lookUp\) is not valid JSON/);
});

test(
  "callFunction parses the model's JSON arguments",
  async () => {
    const group = useExecutors([lookUp()]);
    assert.deepEqual(
      await group.callFunction(
        "lookUp",
        JSON.stringify({ query: "llm-exe docs" }),
      ),
      { result: { hits: ["Result for: llm-exe docs"] }, attributes: {} },
    );
  },
);

test("callFunction hands plain text over as input", async () => {
  const seen: unknown[] = [];
  const group = useExecutors([
    {
      name: "note",
      description: "Note",
      input: "{}",
      handler: async (input: { input: string }) => {
        seen.push(input);
        return "noted";
      },
    },
  ]);
  await group.callFunction("note", "buy milk");
  assert.deepEqual(seen, [{ input: "buy milk" }]);
});

test(
  "callFunction with an unknown name fails with a code",
  { todo: "The error message comes back as if it were the result" },
  async () => {
    const group = useExecutors([lookUp()]);
    const failure = await failureOf(() => group.callFunction("nope", "{}"));
    assert.equal(failure.code, "callable.handler_not_found");
  },
);

test(
  "callFunction rejects when the function fails",
  { todo: "The error message comes back as if it were the result" },
  async () => {
    const cause = new Error("disk full");
    const group = useExecutors([
      {
        name: "save",
        description: "Save",
        input: "{}",
        handler: async () => {
          throw cause;
        },
      },
    ]);
    assert.equal(await thrownBy(() => group.callFunction("save", "{}")), cause);
  },
);

test("validateFunctionInput uses the named validator", async () => {
  const group = useExecutors([lookUp(), sendEmail()]);
  assert.deepEqual(await group.validateFunctionInput("sendEmail", "{}"), {
    result: false,
    attributes: { error: "Missing 'to' field" },
  });
  assert.deepEqual(
    await group.validateFunctionInput("sendEmail", parsed({ to: "a@b.co" })),
    { result: true, attributes: { checked: true } },
  );
  assert.deepEqual(await group.validateFunctionInput("lookUp", "{}"), {
    result: true,
    attributes: {},
  });
});

test(
  "validateFunctionInput parses the model's JSON arguments",
  async () => {
    const group = useExecutors([sendEmail()]);
    assert.deepEqual(
      await group.validateFunctionInput(
        "sendEmail",
        JSON.stringify({ to: "a@b.co" }),
      ),
      { result: true, attributes: { checked: true } },
    );
  },
);

test("validateFunctionInput reports an unknown name as invalid", async () => {
  const answer = await useExecutors([lookUp()]).validateFunctionInput(
    "nope",
    "{}",
  );
  assert.equal(answer.result, false);
  assert.match(String(answer.attributes.error), /nope/);
});
