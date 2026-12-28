import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BaseExecutor,
  LlmExecutorOpenAiFunctions,
  LlmExecutorWithFunctions,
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
import type { ExecutorExecutionMetadata } from "llm-exe";
import {
  asRecord,
  assertNoSecrets,
  failureOf,
  openAiReply,
  thrownBy,
  withWire,
} from "./_support.ts";

const mock = (mockResponse: string) =>
  useLlm("openai.chat-mock.v1", { mockResponse });
const askName = () => createChatPrompt<{ name: string }>("Greet {{name}}");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// -------------------------------------------------------------- llm executor

test("An llm executor renders, calls and parses", async () => {
  await withWire(
    [openAiReply({ role: "assistant", content: "42" })],
    async (wire) => {
      const executor = createLlmExecutor({
        name: "guess-age",
        llm: useLlm("openai.gpt-4.1"),
        prompt: askName().addUserMessage("How old is {{name}}?"),
        parser: createParser("number"),
      });
      assert.equal(await executor.execute({ name: "Ama" }), 42);
      assert.deepEqual(asRecord(wire.calls[0]?.body).messages, [
        { role: "system", content: "Greet Ama" },
        { role: "user", content: "How old is Ama?" },
      ]);
    },
  );
});

test("An executor without a parser returns the text", async () => {
  const executor = createLlmExecutor({ llm: mock(" Hi "), prompt: askName() });
  assert.equal(await executor.execute({ name: "Ama" }), " Hi ");
});

test("A text prompt reaches a chat model as one user message", async () => {
  await withWire([openAiReply()], async (wire) => {
    const executor = createLlmExecutor({
      llm: useLlm("openai.gpt-4.1"),
      prompt: createPrompt<{ name: string }>("text", "Greet {{name}}"),
    });
    await executor.execute({ name: "Ama" });
    assert.deepEqual(asRecord(wire.calls[0]?.body).messages, [
      { role: "user", content: "Greet Ama" },
    ]);
  });
});

test("A prompt can be built from the input", async () => {
  await withWire([openAiReply()], async (wire) => {
    const executor = createLlmExecutor({
      llm: useLlm("openai.gpt-4.1"),
      prompt: (input: { formal: boolean }) =>
        createChatPrompt<{ formal: boolean }>(
          input.formal ? "Good day." : "Hey.",
        ),
    });
    await executor.execute({ formal: true });
    assert.deepEqual(asRecord(wire.calls[0]?.body).messages, [
      { role: "system", content: "Good day." },
    ]);
  });
});

test("An executor waits for async helpers in its prompt", async () => {
  await withWire([openAiReply()], async (wire) => {
    const executor = createLlmExecutor({
      llm: useLlm("openai.gpt-4.1"),
      prompt: createPrompt<{ id: number }>("text", "Greet {{userName id}}", {
        helpers: [
          { name: "userName", handler: async (id: number) => `user ${id}` },
        ],
      }),
    });
    await executor.execute({ id: 7 });
    assert.deepEqual(asRecord(wire.calls[0]?.body).messages, [
      { role: "user", content: "Greet user 7" },
    ]);
  });
});

test("A JSON parser's schema asks the provider for structured output", async () => {
  const schema = defineSchema({
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  });
  const reply = openAiReply({ role: "assistant", content: '{"city":"Accra"}' });
  const options = { traceId: "t" };
  await withWire([reply, reply], async (wire) => {
    const executor = createLlmExecutor({
      llm: useLlm("openai.gpt-4.1"),
      prompt: askName(),
      parser: createParser("json", { schema }),
    });
    assert.deepEqual(await executor.execute({ name: "Ama" }, options), {
      city: "Accra",
    });
    await executor.execute({ name: "Ama" });
    for (const call of wire.calls) {
      const format = asRecord(asRecord(call.body).response_format);
      assert.equal(format.type, "json_schema");
      assert.deepEqual(asRecord(format.json_schema).schema, schema);
    }
  });
  assert.deepEqual(options, { traceId: "t" });
});

test("A jsonSchema passed to one call is used for that call", async () => {
  const jsonSchema = {
    type: "object",
    properties: { a: { type: "number" } },
  };
  await withWire([openAiReply(), openAiReply()], async (wire) => {
    const executor = createLlmExecutor({
      llm: useLlm("openai.gpt-4.1"),
      prompt: askName(),
    });
    await executor.execute({ name: "Ama" }, { jsonSchema });
    await executor.execute({ name: "Ama" });
    const [first, second] = wire.calls.map((call) => asRecord(call.body));
    const format = asRecord(first?.response_format);
    assert.deepEqual(asRecord(format.json_schema).schema, jsonSchema);
    const plain = second?.response_format ?? { type: "text" };
    assert.deepEqual(plain, { type: "text" });
  });
});

test("An executor describes itself and its llm", async () => {
  const executor = createLlmExecutor({
    name: "greeter",
    llm: useLlm("openai.gpt-4.1", { maxTokens: 50 }),
    prompt: askName(),
  });
  const metadata = asRecord(executor.getMetadata({ team: "a" }));
  assert.equal(metadata.name, "greeter");
  assert.equal(metadata.type, "llm-executor");
  assert.equal(metadata.executions, 0);
  assert.equal(metadata.id, executor.id);
  assert.equal(metadata.created, executor.created);
  assert.deepEqual(metadata.metadata, { team: "a" });
  assert.equal(asRecord(metadata.llm).maxTokens, 50);
});

test("Every executor has its own id", () => {
  const ids = [1, 2, 3].map(
    () => createLlmExecutor({ llm: mock("a"), prompt: askName() }).id,
  );
  assert.equal(new Set(ids).size, 3);
});

// ----------------------------------------------------------------- failures

for (const value of [null, undefined]) {
  test(`An executor refuses ${value} and still runs its hooks`, async () => {
    const seen: string[] = [];
    const executor = createLlmExecutor({ llm: mock("a"), prompt: askName() })
      .on("onSuccess", () => seen.push("success"))
      .on("onError", (execution) => seen.push(`error ${execution.errorCode}`))
      .on("onComplete", () => seen.push("complete"));
    const { code, category } = await failureOf(() =>
      // @ts-expect-error the input is required
      executor.execute(value),
    );
    assert.equal(code, "executor.invalid_input");
    assert.equal(category, "executor");
    assert.deepEqual(seen, ["error executor.invalid_input", "complete"]);
  });
}

test("An executor without a prompt says so", async () => {
  const { code } = await failureOf(async () => {
    const executor = createLlmExecutor({
      llm: mock("a"),
      // @ts-expect-error the prompt is required
      prompt: undefined,
    });
    await executor.execute({ name: "Ama" });
  });
  assert.equal(code, "executor.missing_prompt");
});

test("A parser failure says what the reply cost and why it stopped", async () => {
  const reply = openAiReply({ role: "assistant", content: '{"a": ' }, "length");
  await withWire([reply], async () => {
    const executor = createLlmExecutor({
      llm: useLlm("openai.gpt-4.1"),
      prompt: askName(),
      parser: createParser("json"),
    });
    const usage: unknown[] = [];
    executor.on("onError", (execution) => {
      usage.push(execution.handlerOutput?.getResult().usage);
    });
    const { code, context } = await failureOf(() =>
      executor.execute({ name: "Ama" }),
    );
    const cost = { input_tokens: 3, output_tokens: 2, total_tokens: 5 };
    assert.equal(code, "parser.parse_failed");
    assert.equal(context.stopReason, "length");
    assert.deepEqual(context.usage, cost);
    assert.deepEqual(usage, [cost]);
  });
});

test("A provider failure leaves handlerOutput unset", async () => {
  await withWire([{ status: 400, body: { error: { message: "no" } } }], async () => {
    const executor = createLlmExecutor({
      llm: useLlm("openai.gpt-4.1"),
      prompt: askName(),
    });
    const seen: ExecutorExecutionMetadata[] = [];
    executor.on("onError", (execution) => seen.push(execution));
    const { error } = await failureOf(() => executor.execute({ name: "Ama" }));
    const [execution] = seen;
    assert.equal(execution?.handlerOutput, undefined);
    assert.equal(execution?.error, error);
    assert.equal(execution?.errorMessage, error.message);
    assert.equal(execution?.errorCode, "llm.provider_invalid_request");
    assert.equal(execution?.errorCategory, "llm");
    assert.equal(asRecord(execution?.errorContext).status, 400);
    assertNoSecrets(error, [execution, executor.getMetadata()]);
  });
});

test("A thrown value from a parser reaches the caller unchanged", async () => {
  const boom = new RangeError("boom");
  const executor = createLlmExecutor({
    llm: mock("a"),
    prompt: askName(),
    parser: createCustomParser("boom", (): string => {
      throw boom;
    }),
  });
  const seen: unknown[] = [];
  executor.on("onError", ({ error, errorMessage, errorCode }) =>
    seen.push([error, errorMessage, errorCode]),
  );
  assert.equal(await thrownBy(() => executor.execute({ name: "Ama" })), boom);
  assert.deepEqual(seen, [[boom, "boom", undefined]]);
});

// -------------------------------------------------------------------- hooks

test("Hooks run in order and see the whole execution", async () => {
  const order: string[] = [];
  const executions: ExecutorExecutionMetadata[] = [];
  const executors: Record<string, unknown>[] = [];
  const before = Date.now();
  const executor = createLlmExecutor(
    { name: "greeter", llm: mock("42"), prompt: askName(), parser: createParser("number") },
    {
      hooks: {
        onSuccess: [() => order.push("success 1"), () => order.push("success 2")],
        onError: () => order.push("error"),
        onComplete: (execution, metadata) => {
          order.push("complete");
          executions.push(execution);
          executors.push(asRecord(metadata));
        },
      },
    },
  );
  executor.on("onSuccess", ({ output }) => order.push(`success ${output + 1}`));
  await executor.execute({ name: "Ama" }, { traceId: "trace-1" });
  assert.deepEqual(order, ["success 1", "success 2", "success 43", "complete"]);

  const [execution] = executions;
  if (execution === undefined) return assert.fail("no execution");
  assert.deepEqual(execution.input, { name: "Ama" });
  assert.deepEqual(execution.handlerInput, [
    { role: "system", content: "Greet Ama" },
  ]);
  assert.equal(execution.handlerOutput?.getResultText(), "42");
  assert.equal(execution.output, 42);
  assert.equal(execution.error, undefined);
  const { start, end } = execution;
  if (start === null || end === null) return assert.fail("no timing");
  assert.equal(start >= before && end >= start && end <= Date.now(), true);

  const [metadata] = executors;
  assert.equal(metadata?.name, "greeter");
  assert.equal(metadata?.type, "llm-executor");
  assert.equal(metadata?.id, executor.id);
  assert.equal(metadata?.created, executor.created);
  assert.equal(metadata?.executions, 1);
  assert.equal(metadata?.traceId, "trace-1");
  assert.equal(metadata?.metadata, undefined);
});

test("Every closing hook can work out how long the run took", async () => {
  const times: [hook: string, start: number | null, end: number | null][] = [];
  const work = createCoreExecutor(async ({ fail }: { fail: boolean }) => {
    await pause(5);
    if (fail) throw new Error("no");
    return 1;
  })
    .on("onSuccess", ({ start, end }) => times.push(["onSuccess", start, end]))
    .on("onError", ({ start, end }) => times.push(["onError", start, end]))
    .on("onComplete", ({ start, end }) => times.push(["onComplete", start, end]));
  await work.execute({ fail: false });
  await thrownBy(() => work.execute({ fail: true }));
  assert.deepEqual(
    times.map(([hook]) => hook),
    ["onSuccess", "onComplete", "onError", "onComplete"],
  );
  for (const [hook, start, end] of times) {
    if (start === null || end === null) return assert.fail(`${hook} has no timing`);
    assert.equal(end - start >= 4, true, `${hook}: ${end - start}ms`);
  }
  // Both hooks of one run report the same moment.
  assert.equal(times[0]?.[2], times[1]?.[2]);
  assert.equal(times[2]?.[2], times[3]?.[2]);
});

test("A hook that throws doesn't change the result, and later hooks hear of it", async () => {
  const errors: unknown[] = [];
  const executor = createCoreExecutor((input: { n: number }) => input.n * 2)
    .on("onSuccess", () => {
      throw new Error("logging failed");
    })
    .on("onSuccess", () => {
      throw "just text";
    })
    .on("onComplete", ({ hookErrors }) => {
      for (const record of hookErrors ?? []) {
        errors.push([record.hook, record.errorMessage]);
      }
      throw new Error("last hook");
    });
  assert.equal(await executor.execute({ n: 2 }), 4);
  assert.deepEqual(errors, [
    ["onSuccess", "logging failed"],
    ["onSuccess", "just text"],
  ]);
});

test("A hook that rejects can't crash the process", async () => {
  const stray: unknown[] = [];
  const listen = (reason: unknown) => stray.push(reason);
  process.on("unhandledRejection", listen);
  try {
    const executor = createCoreExecutor(() => 1).on("onComplete", async () => {
      throw new Error("async hook");
    });
    assert.equal(await executor.execute({}), 1);
    await pause(10);
    assert.deepEqual(stray, []);
  } finally {
    process.off("unhandledRejection", listen);
  }
});

test("A hook can't change what the caller or the next hook gets", async () => {
  const outputs: unknown[] = [];
  const executor = createCoreExecutor(() => 1)
    .on("onSuccess", (execution) => {
      execution.output = 99;
    })
    .on("onComplete", ({ output }) => outputs.push(output));
  assert.equal(await executor.execute({}), 1);
  assert.deepEqual(outputs, [1]);
});

test("on, off, once, clearHooks and getHookCount agree", async () => {
  const calls: string[] = [];
  const first = () => calls.push("first");
  const second = () => calls.push("second");
  const executor = createCoreExecutor(() => 1);
  assert.deepEqual(executor.getHookCount(), {
    onSuccess: 0,
    onError: 0,
    onComplete: 0,
  });
  executor.on("onSuccess", first).on("onSuccess", first);
  executor.once("onComplete", second);
  assert.deepEqual(executor.getHookCount(), {
    onSuccess: 1,
    onError: 0,
    onComplete: 1,
  });
  await executor.execute({});
  await executor.execute({});
  assert.deepEqual(calls, ["first", "second", "first"]);
  assert.equal(executor.getHookCount("onComplete"), 0);

  executor.once("onComplete", second).off("onComplete", second);
  executor.off("onSuccess", first);
  await executor.execute({});
  assert.deepEqual(calls, ["first", "second", "first"]);

  executor.setHooks({ onSuccess: [first, second], onError: first });
  assert.equal(executor.getHookCount("onSuccess"), 2);
  executor.clearHooks("onSuccess");
  assert.deepEqual(executor.getHookCount(), {
    onSuccess: 0,
    onError: 1,
    onComplete: 0,
  });
  executor.clearHooks();
  assert.equal(executor.getHookCount("onError"), 0);
  executor.on("onComplete", first).removeHook("onComplete", first);
  assert.equal(executor.getHookCount("onComplete"), 0);
});

test("once fires once under parallel calls", async () => {
  let calls = 0;
  const executor = createCoreExecutor(async () => pause(5));
  executor.once("onComplete", () => {
    calls += 1;
  });
  await Promise.all([1, 2, 3].map(() => executor.execute({})));
  assert.equal(calls, 1);
});

test("The 101st hook on one event is refused", async () => {
  const executor = createCoreExecutor(() => 1);
  for (let index = 0; index < 100; index += 1) {
    executor.on("onSuccess", () => {});
  }
  assert.equal(executor.getHookCount("onSuccess"), 100);
  const { code, context } = await failureOf(() =>
    executor.on("onSuccess", () => {}),
  );
  assert.equal(code, "executor.hook_limit_reached");
  assert.equal(context.hook, "onSuccess");
  assert.equal(context.maxHooksPerEvent, 100);
  executor.on("onError", () => {});
  assert.equal(executor.getHookCount("onError"), 1);
});

// ----------------------------------------------------------------- trace ids

test("A call's trace id wins over the executor's, then the llm's", async () => {
  const seen: unknown[] = [];
  const llm = useLlm("openai.chat-mock.v1", {
    mockResponse: "a",
    traceId: "from-llm",
  });
  const executor = createLlmExecutor({
    llm,
    prompt: askName(),
    parser: createCustomParser("trace", (_text, context) => {
      seen.push(context.traceId);
      return 1;
    }),
  }).on("onComplete", (_execution, metadata) => seen.push(metadata.traceId));
  await executor.execute({ name: "Ama" });
  executor.withTraceId("from-executor");
  await executor.execute({ name: "Ama" });
  await executor.execute({ name: "Ama" }, { traceId: "from-call" });
  await executor.execute({ name: "Ama" });
  assert.deepEqual(seen, [
    "from-llm",
    "from-llm",
    "from-executor",
    "from-executor",
    "from-call",
    "from-call",
    "from-executor",
    "from-executor",
  ]);
  assert.equal(executor.getTraceId(), "from-executor");
});

test("An executor without a trace id reports null", async () => {
  const seen: unknown[] = [];
  const executor = createCoreExecutor(() => 1).on(
    "onComplete",
    (_execution, metadata) => seen.push(metadata.traceId),
  );
  await executor.execute({});
  assert.deepEqual(seen, [null]);
  assert.equal(executor.getTraceId(), null);
});

test("Parallel calls on one executor keep their own input, output and trace", async () => {
  const seen: unknown[] = [];
  const executor = createCoreExecutor(async (input: { ms: number }) => {
    await pause(input.ms);
    return `waited ${input.ms}`;
  }).on("onComplete", ({ input, output }, { traceId }) =>
    seen.push([input.ms, output, traceId]),
  );
  const results = await Promise.all(
    [20, 5, 10].map((ms) => executor.execute({ ms }, { traceId: `t${ms}` })),
  );
  assert.deepEqual(results, ["waited 20", "waited 5", "waited 10"]);
  assert.deepEqual(seen, [
    [5, "waited 5", "t5"],
    [10, "waited 10", "t10"],
    [20, "waited 20", "t20"],
  ]);
  assert.equal(executor.executions, 3);
});

// ------------------------------------------------------------ core executor

test("A core executor wraps a sync or async function", async () => {
  const count = createCoreExecutor(async (input: { text: string }) => ({
    wordCount: input.text.split(" ").length,
  }));
  assert.deepEqual(await count.execute({ text: "Hello world from llm-exe" }), {
    wordCount: 4,
  });
  const double = createCoreExecutor((input: { n: number }) => input.n * 2);
  assert.equal(await double.execute({ n: 2 }), 4);
});

test("A core executor takes its name from its function", () => {
  function countWords() {
    return 1;
  }
  assert.equal(createCoreExecutor(countWords).name, "countWords");
  assert.equal(createCoreExecutor(countWords).getMetadata().type, "function-executor");
});

test("A core executor passes a failure on and reports it", async () => {
  const boom = new Error("boom");
  const seen: unknown[] = [];
  const executor = createCoreExecutor(async (): Promise<number> => {
    throw boom;
  })
    .on("onSuccess", () => seen.push("success"))
    .on("onError", ({ error }) => seen.push(error))
    .on("onComplete", ({ output }) => seen.push(output));
  assert.equal(await thrownBy(() => executor.execute({})), boom);
  assert.deepEqual(seen, [boom, undefined]);
});

test("Executors chain: one's output is the next one's input", async () => {
  const pick = createLlmExecutor({
    llm: mock("- red\n- blue"),
    prompt: createChatPrompt<{ topic: string }>("Colors for {{topic}}"),
    parser: createParser("listToArray"),
  });
  const count = createCoreExecutor((input: { colors: string[] }) =>
    input.colors.join("+"),
  );
  const colors = await pick.execute({ topic: "a flag" });
  assert.equal(await count.execute({ colors }), "red+blue");
});

test("A subclass of BaseExecutor gets hooks, input and output steps", async () => {
  class Doubler extends BaseExecutor<{ n: number }, string> {
    constructor() {
      super("doubler", "math-executor");
    }
    async handler(input: number): Promise<number> {
      return input * 2;
    }
    async getHandlerInput(input: { n: number }): Promise<number> {
      return input.n + 1;
    }
    getHandlerOutput(out: number): string {
      return `got ${out}`;
    }
  }
  const seen: unknown[] = [];
  const executor = new Doubler().on("onComplete", (execution, metadata) =>
    seen.push([
      metadata.name,
      metadata.type,
      execution.handlerInput,
      execution.handlerOutput,
      execution.output,
    ]),
  );
  assert.equal(await executor.execute({ n: 4 }), "got 10");
  assert.deepEqual(seen, [["doubler", "math-executor", 5, 10, "got 10"]]);
});

// -------------------------------------------------------- function executors

const functions = [
  {
    name: "get_weather",
    description: "Current weather",
    parameters: { type: "object", properties: { city: { type: "string" } } },
  },
];
const toolCallReply = openAiReply(
  {
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Accra"}' },
      },
    ],
  },
  "tool_calls",
);

test("A function executor returns tool calls, or the parsed text", async () => {
  await withWire(
    [toolCallReply, openAiReply({ role: "assistant", content: "31" })],
    async (wire) => {
      const executor = createLlmFunctionExecutor({
        llm: useLlm("openai.gpt-4.1"),
        prompt: createChatPrompt<{ input: string }>("Help.").addUserMessage(
          "{{input}}",
        ),
        parser: createParser("number"),
      });
      assert.equal(executor instanceof LlmExecutorWithFunctions, true);
      const options = { functionCall: "auto", functions } as const;
      const before = structuredClone(options);

      const call = await executor.execute({ input: "Weather?" }, options);
      assert.equal(guards.hasFunctionCall(call), true);
      assert.deepEqual(call, [
        {
          type: "function_use",
          name: "get_weather",
          input: { city: "Accra" },
          functionId: "call_1",
        },
      ]);
      const answer = await executor.execute({ input: "Weather?" }, options);
      assert.equal(guards.hasFunctionCall(answer), false);
      assert.equal(answer, 31);
      assert.deepEqual(options, before);
      assert.equal(asRecord(wire.calls[0]?.body).tool_choice, "auto");
    },
  );
});

test("A function executor without a parser returns text as it is", async () => {
  const executor = new LlmExecutorWithFunctions({
    llm: mock("plain"),
    prompt: askName(),
  });
  assert.equal(
    await executor.execute({ name: "Ama" }, { functionCall: "auto", functions }),
    "plain",
  );
});

test("A plain executor says so when the answer is a tool call", async () => {
  for (const parser of [undefined, createParser("json"), createParser("number")]) {
    await withWire([toolCallReply], async () => {
      const executor = createLlmExecutor({
        llm: useLlm("openai.gpt-4.1"),
        prompt: askName(),
        ...(parser ? { parser } : {}),
      });
      const { context, message } = await failureOf(() =>
        executor.execute({ name: "Ama" }, { functionCall: "auto", functions }),
      );
      assert.equal(context.reason, "unhandled_tool_call");
      assert.equal(message.includes("get_weather"), true, message);
      assert.equal(message.includes("createLlmFunctionExecutor"), true, message);
    });
  }
});

test("A plain executor keeps the text that comes with a tool call", async () => {
  const both = openAiReply(
    {
      role: "assistant",
      content: "Let me look.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "get_weather", arguments: "{}" } },
      ],
    },
    "tool_calls",
  );
  await withWire([both], async () => {
    const executor = createLlmExecutor({ llm: useLlm("openai.gpt-4.1"), prompt: askName() });
    assert.equal(
      await executor.execute({ name: "Ama" }, { functionCall: "auto", functions }),
      "Let me look.",
    );
  });
});

test("The deprecated OpenAI function executor returns one call", async () => {
  await withWire([toolCallReply], async () => {
    const executor = new LlmExecutorOpenAiFunctions({
      llm: useLlm("openai.gpt-4.1"),
      prompt: askName(),
      parser: createParser("string"),
    });
    assert.deepEqual(
      await executor.execute(
        { name: "Ama" },
        { functionCall: "auto", functions },
      ),
      { name: "get_weather", arguments: { city: "Accra" } },
    );
  });
});

test("An executor doesn't change its input", async () => {
  const input = { name: "Ama", tags: ["a"] };
  const before = structuredClone(input);
  const executor = createLlmExecutor({
    llm: mock("a"),
    prompt: createChatPrompt<{ name: string; tags: string[] }>("{{name}}"),
  });
  await executor.execute(input);
  assert.deepEqual(input, before);
});

test("runHook runs one event's hooks and reports those that throw", () => {
  const broken = new Error("broken hook");
  const seen: string[] = [];
  const executor = createCoreExecutor(() => 1)
    .on("onSuccess", (metadata, { traceId }) => {
      seen.push(`${metadata.output} ${traceId}`);
    })
    .on("onSuccess", () => {
      throw broken;
    })
    .on("onError", () => {
      seen.push("wrong event");
    });
  const metadata = { start: 1, end: 2, input: {}, output: 7 };
  assert.deepEqual(executor.runHook("onSuccess", metadata, "trace-1"), [
    { hook: "onSuccess", error: broken, errorMessage: "broken hook" },
  ]);
  assert.deepEqual(executor.runHook("onComplete", metadata), []);
  assert.deepEqual(seen, ["7 trace-1"]);
});
