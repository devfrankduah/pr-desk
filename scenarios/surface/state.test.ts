import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BaseStateItem,
  DefaultState,
  DefaultStateItem,
  createDialogue,
  createState,
  createStateFrom,
  createStateItem,
  useLlm,
} from "llm-exe";
import type { IChatMessages } from "llm-exe";
import {
  anthropicReply,
  capturedConsole,
  failureOf,
  geminiReply,
  openAiReply,
  thrownBy,
  withWire,
} from "./_support.ts";

type Dialogue = ReturnType<typeof createDialogue>;

const messageOf = async (run: () => unknown): Promise<string> => {
  const error = await thrownBy(run);
  return error instanceof Error ? error.message : assert.fail("not an Error");
};

const toolCall = {
  role: "function_call",
  content: null,
  function_call: { id: "call_1", name: "lookUp", arguments: '{"id":7}' },
} as const;
const toolResult = {
  role: "function",
  id: "call_1",
  name: "lookUp",
  content: '{"status":"open"}',
} as const;
const image = [
  { type: "text", text: "What is this?" },
  { type: "image_url", image_url: { url: "https://example.com/a.png" } },
] as const;

// ---------------------------------------------------------------- dialogue

const dialogueMethods: [string, (d: Dialogue) => Dialogue, unknown[]][] = [
  [
    "setUserMessage",
    (d) => d.setUserMessage("Hi"),
    [{ role: "user", content: "Hi" }],
  ],
  [
    "setUserMessage with a name",
    (d) => d.setUserMessage("Hi", "Ama"),
    [{ role: "user", content: "Hi", name: "Ama" }],
  ],
  [
    "setUserMessage with an image",
    (d) => d.setUserMessage([...image]),
    [{ role: "user", content: [...image] }],
  ],
  [
    "addUserMessage",
    (d) => d.addUserMessage("Hi", "Ama"),
    [{ role: "user", content: "Hi", name: "Ama" }],
  ],
  [
    "setAssistantMessage",
    (d) => d.setAssistantMessage("Hello"),
    [{ role: "assistant", content: "Hello" }],
  ],
  [
    "setAssistantMessage with output text",
    (d) => d.setAssistantMessage({ type: "text", text: "Hello" }),
    [{ role: "assistant", content: "Hello" }],
  ],
  [
    "addAssistantMessage",
    (d) => d.addAssistantMessage("Hello"),
    [{ role: "assistant", content: "Hello" }],
  ],
  [
    "setSystemMessage",
    (d) => d.setSystemMessage("Be brief."),
    [{ role: "system", content: "Be brief." }],
  ],
  [
    "addSystemMessage",
    (d) => d.addSystemMessage("Be brief."),
    [{ role: "system", content: "Be brief." }],
  ],
  [
    "setToolMessage",
    (d) => d.setToolMessage(toolResult.content, "lookUp", "call_1"),
    [toolResult],
  ],
  [
    "addToolMessage",
    (d) => d.addToolMessage(toolResult.content, "lookUp", "call_1"),
    [toolResult],
  ],
  [
    "setFunctionMessage",
    (d) => d.setFunctionMessage(toolResult.content, "lookUp", "call_1"),
    [toolResult],
  ],
  [
    "addFunctionMessage",
    (d) => d.addFunctionMessage(toolResult.content, "lookUp", "call_1"),
    [toolResult],
  ],
  [
    "setToolCallMessage",
    (d) => d.setToolCallMessage(toolCall.function_call),
    [toolCall],
  ],
  [
    "addToolCallMessage",
    (d) => d.addToolCallMessage(toolCall.function_call),
    [toolCall],
  ],
  [
    "setFunctionCallMessage",
    (d) => d.setFunctionCallMessage(toolCall.function_call),
    [toolCall],
  ],
  [
    "setFunctionCallMessage in the legacy format",
    (d) =>
      d.setFunctionCallMessage({ function_call: toolCall.function_call }),
    [toolCall],
  ],
  [
    "addFunctionCallMessage",
    (d) => d.addFunctionCallMessage(toolCall.function_call),
    [toolCall],
  ],
  [
    "setMessageTurn",
    (d) => d.setMessageTurn("Hi", "Hello"),
    [
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
    ],
  ],
  [
    "addMessageTurn with a system message",
    (d) => d.addMessageTurn("Hi", "Hello", "Be brief."),
    [
      { role: "system", content: "Be brief." },
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
    ],
  ],
];
for (const [label, add, expected] of dialogueMethods) {
  test(`Dialogue ${label} adds the message and returns itself`, () => {
    const dialogue = createDialogue("chat");
    assert.equal(add(dialogue), dialogue);
    // JSON drops the difference between a missing key and an undefined one.
    assert.deepEqual(
      JSON.parse(JSON.stringify(dialogue.getHistory())),
      expected,
    );
  });
}

const history: IChatMessages = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "Look up 7" },
  toolCall,
  toolResult,
  { role: "assistant", content: "It is open." },
];

for (const method of ["setHistory", "addHistory"] as const) {
  test(`Dialogue ${method} loads every kind of message`, () => {
    const dialogue = createDialogue("chat");
    assert.equal(dialogue[method](history), dialogue);
    assert.deepEqual(
      JSON.parse(JSON.stringify(dialogue.getHistory())),
      JSON.parse(JSON.stringify(history)),
    );
  });
}

test("Loading Gemini's model role becomes assistant", () => {
  const dialogue = createDialogue("chat").setHistory([
    { role: "model", content: "Hello" },
  ]);
  assert.deepEqual(dialogue.getHistory(), [
    { role: "assistant", content: "Hello" },
  ]);
});

test("Messages keep the order they were added in", () => {
  const dialogue = createDialogue("chat")
    .setUserMessage("1")
    .setAssistantMessage("2")
    .setHistory([{ role: "user", content: "3" }])
    .setMessageTurn("4", "5");
  assert.deepEqual(
    dialogue.getHistory().map(({ content }) => content),
    ["1", "2", "3", "4", "5"],
  );
});

test("Pushing to the returned history leaves the dialogue alone", () => {
  const dialogue = createDialogue("chat").setUserMessage("Hi");
  dialogue.getHistory().push({ role: "user", content: "Extra" });
  assert.deepEqual(dialogue.getHistory(), [{ role: "user", content: "Hi" }]);
});

test("Text with template braces is stored as it is", () => {
  const dialogue = createDialogue("chat").setUserMessage("{{secret}} & <b>");
  assert.deepEqual(dialogue.getHistory(), [
    { role: "user", content: "{{secret}} & <b>" },
  ]);
});

test("resetValue clears a dialogue so it can be reused", () => {
  const dialogue = createDialogue("chat").setUserMessage("Hi");
  dialogue.resetValue();
  assert.deepEqual(dialogue.getHistory(), []);
  dialogue.setUserMessage("Again");
  assert.deepEqual(dialogue.getHistory(), [
    { role: "user", content: "Again" },
  ]);
  dialogue.resetValue();
  assert.deepEqual(dialogue.getHistory(), []);
});

test("A dialogue serializes with its name and messages", () => {
  const dialogue = createDialogue("chat").setHistory(history);
  assert.equal(dialogue.name, "chat");
  assert.equal(dialogue.getKey(), "chat");
  assert.deepEqual(JSON.parse(JSON.stringify(dialogue.serialize())), {
    class: "Dialogue",
    name: "chat",
    value: JSON.parse(JSON.stringify(history)),
  });
});

test(
  "A tool that returned nothing still answers its call",
  { todo: "An empty tool result is dropped, leaving the call unanswered" },
  () => {
    const dialogue = createDialogue("chat")
      .setToolCallMessage(toolCall.function_call)
      .setToolMessage("", "lookUp", "call_1");
    assert.deepEqual(
      dialogue.getHistory().map(({ role }) => role),
      ["function_call", "function"],
    );
  },
);

const invalidToolCalls: [string, (d: Dialogue) => unknown][] = [
  // @ts-expect-error a tool call is an object
  ["setToolCallMessage(null)", (d) => d.setToolCallMessage(null)],
  // @ts-expect-error a function call is an object
  ["setFunctionCallMessage(text)", (d) => d.setFunctionCallMessage("lookUp")],
  [
    "setFunctionCallMessage without its function_call",
    // @ts-expect-error the legacy format needs a function_call
    (d) => d.setFunctionCallMessage({ function_call: null }),
  ],
];
for (const [label, add] of invalidToolCalls) {
  test(`Dialogue ${label} is refused`, async () => {
    const dialogue = createDialogue("chat");
    const failure = await failureOf(() => add(dialogue));
    assert.equal(failure.code, "state.invalid_arguments");
    assert.equal(failure.category, "state");
    assert.deepEqual(dialogue.getHistory(), []);
  });
}

// ------------------------------------------------------------ addFromOutput

test("addFromOutput adds an answer from a call", async () => {
  await withWire([openAiReply()], async () => {
    const llm = useLlm("openai.gpt-4.1");
    const dialogue = createDialogue("chat").setUserMessage("Hello");
    const output = await llm.call(dialogue.getHistory());
    assert.equal(dialogue.addFromOutput(output), dialogue);
    assert.deepEqual(dialogue.getHistory(), [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi" },
    ]);
  });
});

test("addFromOutput also takes the plain result", async () => {
  await withWire([openAiReply()], async () => {
    const output = await useLlm("openai.gpt-4.1").call("Hello");
    assert.deepEqual(
      createDialogue("chat").addFromOutput(output.getResult()).getHistory(),
      [{ role: "assistant", content: "Hi" }],
    );
  });
});

const spokenCall = [
  { role: "assistant", content: "Let me check." },
  toolCall,
];
const callReplies = [
  [
    "openai.gpt-4.1",
    openAiReply(
      {
        role: "assistant",
        content: "Let me check.",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "lookUp", arguments: '{"id":7}' },
          },
        ],
      },
      "tool_calls",
    ),
  ],
  [
    "anthropic.claude-sonnet-4-6",
    anthropicReply(
      [
        { type: "text", text: "Let me check." },
        { type: "tool_use", id: "call_1", name: "lookUp", input: { id: 7 } },
      ],
      "tool_use",
    ),
  ],
] as const;
for (const [model, reply] of callReplies) {
  test(`addFromOutput keeps text and tool calls in order: ${model}`, async () => {
    await withWire([reply], async () => {
      const output = await useLlm(model).call("Look up 7");
      assert.deepEqual(
        createDialogue("chat").addFromOutput(output).getHistory(),
        spokenCall,
      );
    });
  });
}

test("addFromOutput pairs a Gemini call with an id it can answer", async () => {
  await withWire(
    [geminiReply([{ functionCall: { name: "lookUp", args: { id: 7 } } }])],
    async () => {
      const output = await useLlm("google.gemini-2.5-flash").call("Look up 7");
      const [message] = createDialogue("chat")
        .addFromOutput(output)
        .getHistory();
      const call = output
        .getResult()
        .content.find((part) => part.type === "function_use");
      assert.notEqual(call?.functionId, undefined);
      assert.deepEqual(message, {
        ...toolCall,
        function_call: { ...toolCall.function_call, id: call?.functionId },
      });
    },
  );
});

test("addFromOutput keeps every parallel call", async () => {
  const call = (id: string) => ({
    type: "tool_use",
    id,
    name: "lookUp",
    input: { id },
  });
  await withWire(
    [anthropicReply([call("call_1"), call("call_2")], "tool_use")],
    async () => {
      const output = await useLlm("anthropic.claude-sonnet-4-6").call("Go");
      assert.deepEqual(
        createDialogue("chat")
          .addFromOutput(output)
          .getHistory()
          .map((message) =>
            message.role === "function_call"
              ? message.function_call
              : message.role,
          ),
        [
          { id: "call_1", name: "lookUp", arguments: '{"id":"call_1"}' },
          { id: "call_2", name: "lookUp", arguments: '{"id":"call_2"}' },
        ],
      );
    },
  );
});

// -------------------------------------------------------------- state items

test("A state item holds, changes and resets its value", () => {
  const item = createStateItem("userIntent", "unknown");
  assert.equal(item instanceof DefaultStateItem, true);
  assert.equal(item instanceof BaseStateItem, true);
  assert.equal(item.getKey(), "userIntent");
  assert.equal(item.getValue(), "unknown");
  item.setValue("booking");
  assert.equal(item.getValue(), "booking");
  assert.deepEqual(item.serializeValue(), { userIntent: "booking" });
  item.resetValue();
  assert.equal(item.getValue(), "unknown");
});

test("A state item refuses a value of another type", async () => {
  const item = createStateItem("userIntent", "unknown");
  assert.equal(
    await messageOf(() => item.setValue(7)),
    "Invalid value type. Expected string, received number",
  );
  assert.equal(item.getValue(), "unknown");
});

test("resetValue restores an array and an object after edits", () => {
  const list = createStateItem("tags", ["new"]);
  list.getValue().push("urgent");
  list.resetValue();
  assert.deepEqual(list.getValue(), ["new"]);
  const record = createStateItem("form", { name: "" });
  record.getValue().name = "Ama";
  record.resetValue();
  assert.deepEqual(record.getValue(), { name: "" });
});

test("A custom state item keeps its own type and methods", () => {
  class Counter extends BaseStateItem<number> {
    constructor() {
      super("counter", 0);
    }
    increment(): number {
      this.setValue(this.getValue() + 1);
      return this.getValue();
    }
  }
  const counter = createState().createContextItem(new Counter());
  assert.equal(counter.increment(), 1);
  assert.equal(counter.increment(), 2);
  assert.deepEqual(counter.serializeValue(), { counter: 2 });
  assert.equal(counter.serialize().name, "counter");
});

// -------------------------------------------------------------------- state

test("A state creates and finds its dialogues", async () => {
  const state = createState();
  assert.equal(state instanceof DefaultState, true);
  const chat = state.createDialogue("chat");
  assert.equal(state.getDialogue("chat"), chat);
  assert.equal(state.useDialogue("chat"), chat);
  assert.deepEqual(Object.keys(state.dialogues), ["chat"]);
  assert.equal(
    await messageOf(() => state.createDialogue("chat")),
    "Dialogue already exists",
  );
  assert.equal(
    await messageOf(() => state.getDialogue("missing")),
    "Invalid dialogue missing",
  );
});

test("A dialogue without a name is the default one", () => {
  const state = createState();
  const chat = state.createDialogue();
  assert.equal(state.getDialogue(), chat);
  assert.equal(state.useDialogue(), chat);
});

test("A state holds typed context items", async () => {
  const state = createState();
  const item = createStateItem("userIntent", "unknown");
  assert.equal(state.createContextItem(item), item);
  assert.equal(state.getContext<string>("userIntent"), item);
  item.setValue("booking");
  assert.equal(state.getContextValue<string>("userIntent"), "booking");
  await thrownBy(() =>
    state.createContextItem(createStateItem("userIntent", "other")),
  );
  assert.equal(state.getContextValue<string>("userIntent"), "booking");
});

test("Only a state item can be added to the context", async () => {
  const state = createState();
  const error = await thrownBy(() =>
    // @ts-expect-error a plain object is no state item
    state.createContextItem({ key: "userIntent", value: "unknown" }),
  );
  assert.equal(error instanceof Error, true);
  assert.deepEqual(Object.keys(state.context), []);
});

// Names can come from users, and every plain object already has these.
const nameTodo = "the records are plain objects, so a name on Object.prototype looks taken";
const protoTodo = "a plain object drops this name, so it is gone after a save";
for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
  const todo = name === "__proto__" ? protoTodo : nameTodo;
  test(`${name} is a dialogue name like any other`, { todo }, () => {
    const state = createState();
    assert.throws(() => state.getDialogue(name));
    state.useDialogue(name).setUserMessage("Hi");
    const restored = createStateFrom(JSON.parse(JSON.stringify(state.serialize())));
    assert.deepEqual(restored.getDialogue(name).getHistory(), [
      { role: "user", content: "Hi" },
    ]);
  });

  test(`${name} is a context key like any other`, { todo }, () => {
    const state = createState();
    assert.equal(state.getContextValue(name), undefined);
    state.createContextItem(createStateItem(name, "booking"));
    const restored = createStateFrom(JSON.parse(JSON.stringify(state.serialize())));
    assert.equal(restored.getContextValue(name), "booking");
  });

  test(`${name} is an attribute like any other`, { todo: name === "__proto__" && protoTodo }, () => {
    const state = createState();
    state.setAttribute(name, 1);
    assert.equal(createStateFrom(JSON.parse(JSON.stringify(state.serialize()))).attributes[name], 1);
  });
}

test("Attributes can be set, changed, deleted and cleared", () => {
  const state = createState();
  state.setAttribute("user", { id: 7 });
  state.setAttribute("turns", 1);
  state.setAttribute("turns", 2);
  state.setAttribute("done", false);
  assert.deepEqual(state.attributes, {
    user: { id: 7 },
    turns: 2,
    done: false,
  });
  state.deleteAttribute("user");
  state.deleteAttribute("missing");
  assert.deepEqual(state.attributes, { turns: 2, done: false });
  state.clearAttributes();
  assert.deepEqual(state.attributes, {});
});

test("Two states share nothing", () => {
  const first = createState();
  const second = createState();
  first.createDialogue("chat").setUserMessage("Hi");
  first.setAttribute("turns", 1);
  first.createContextItem(createStateItem("userIntent", "unknown"));
  assert.deepEqual(second.serialize(), createState().serialize());
  assert.deepEqual(Object.keys(second.dialogues), []);
});

const busyState = () => {
  const state = createState();
  state.createDialogue("chat").setHistory(history).setUserMessage([...image]);
  state.createDialogue("notes").setUserMessage("Remember the milk", "Ama");
  const intent = state.createContextItem(createStateItem("intent", "unknown"));
  intent.setValue("booking");
  state.createContextItem(createStateItem("tags", ["new", "urgent"]));
  state.createContextItem(createStateItem("turns", 0));
  state.createContextItem(createStateItem("done", false));
  state.setAttribute("user", { id: 7, name: "Ama" });
  state.setAttribute("locale", "en");
  return state;
};
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

test("A saved state comes back complete", () => {
  const saved = asJson(busyState().serialize());
  const restored = createStateFrom(saved);
  assert.equal(restored instanceof DefaultState, true);
  assert.deepEqual(asJson(restored.serialize()), saved);
  assert.deepEqual(
    asJson(restored.getDialogue("chat").getHistory()),
    asJson(busyState().getDialogue("chat").getHistory()),
  );
  assert.equal(restored.getContextValue<string>("intent"), "booking");
  assert.deepEqual(restored.getContextValue<string[]>("tags"), [
    "new",
    "urgent",
  ]);
  assert.equal(restored.getContextValue<number>("turns"), 0);
  assert.equal(restored.getContextValue<boolean>("done"), false);
  assert.deepEqual(restored.attributes, {
    user: { id: 7, name: "Ama" },
    locale: "en",
  });
});

test("A restored state carries on working", () => {
  const restored = createStateFrom(asJson(busyState().serialize()));
  restored.getDialogue("notes").setAssistantMessage("Will do");
  restored.getContext<string>("intent").setValue("refund");
  restored.createDialogue("fresh").setUserMessage("New");
  assert.deepEqual(restored.getDialogue("notes").getHistory().at(-1), {
    role: "assistant",
    content: "Will do",
  });
  assert.equal(restored.getContextValue<string>("intent"), "refund");
  assert.deepEqual(Object.keys(restored.dialogues), [
    "chat",
    "notes",
    "fresh",
  ]);
});

test("Clearing a restored dialogue empties it", () => {
  const restored = createStateFrom(asJson(busyState().serialize()));
  restored.getDialogue("notes").resetValue();
  assert.deepEqual(restored.getDialogue("notes").getHistory(), []);
});

test("Restoring leaves the saved copy alone", () => {
  const saved = asJson(busyState().serialize());
  const before = structuredClone(saved);
  const restored = createStateFrom(saved);
  restored.getDialogue("chat").setUserMessage("More");
  restored.setAttribute("locale", "fr");
  restored.getContextValue<string[]>("tags").push("late");
  assert.deepEqual(saved, before);
});

test("Later edits don't reach an earlier snapshot", () => {
  const state = busyState();
  const snapshot = state.serialize();
  const before = asJson(snapshot);
  state.getDialogue("chat").setUserMessage("More");
  state.setAttribute("locale", "fr");
  state.getContext<string[]>("tags").setValue(["late"]);
  assert.deepEqual(asJson(snapshot), before);
});

test("No saved state gives an empty one", () => {
  assert.deepEqual(
    createStateFrom(undefined).serialize(),
    createState().serialize(),
  );
  assert.deepEqual(createState().serialize(), {
    dialogues: {},
    context: {},
    attributes: {},
  });
});

test("saveState only logs until it is overridden", async () => {
  const { lines } = await capturedConsole("log", () =>
    createState().saveState(),
  );
  assert.deepEqual(lines, ["Save not implemented in default state."]);
});

test("An overridden saveState sees dialogues and attributes", async () => {
  const saves: string[] = [];
  class SavedState extends DefaultState {
    async saveState() {
      saves.push(
        JSON.stringify({
          dialogues: Object.keys(this.dialogues),
          attributes: this.attributes,
        }),
      );
    }
  }
  const state = new SavedState();
  state.createDialogue("chat");
  state.setAttribute("turns", 1);
  await state.saveState();
  assert.deepEqual(saves, ['{"dialogues":["chat"],"attributes":{"turns":1}}']);
});
