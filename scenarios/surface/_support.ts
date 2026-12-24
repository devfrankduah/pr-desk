import assert from "node:assert/strict";
import { inspect } from "node:util";
import {
  formatLlmExeErrorForLog,
  isLlmExeError,
  serializeLlmExeError,
} from "llm-exe";
import type { BaseLlm, IChatMessages, LlmExeError } from "llm-exe";
import type { ErrorCodes } from "llm-exe";
import { scripted } from "../../testing/wire.ts";
import type { Wire, WireCall, WireReply } from "../../testing/wire.ts";

export type Reply = Parameters<typeof scripted>[0][number];
export type CallOptions = NonNullable<Parameters<BaseLlm["call"]>[1]>;
type CallResult = Awaited<ReturnType<BaseLlm["call"]>>;
export type Output = ReturnType<CallResult["getResult"]>;

/** Runs against scripted replies, then checks that every reply was used. */
export async function withWire<T>(
  replies: Reply[],
  run: (wire: Wire) => Promise<T>,
): Promise<T> {
  const wire = scripted(replies);
  try {
    const result = await run(wire);
    wire.assertClean();
    return result;
  } finally {
    wire.restore();
  }
}

export type Exchange = {
  request: WireCall;
  body: Record<string, unknown>;
  result: CallResult;
  output: Output;
};

/** One call, one reply: what was sent and what came back. */
export async function exchange(
  llm: Pick<BaseLlm, "call">,
  reply: WireReply,
  messages: string | IChatMessages = "Hello",
  options?: CallOptions,
): Promise<Exchange> {
  return withWire([reply], async (wire) => {
    const result = await llm.call(messages, options);
    const request = wire.calls[0];
    assert.equal(wire.calls.length, 1);
    assert.notEqual(request, undefined);
    if (request === undefined) throw new Error("unreachable");
    return {
      request,
      body: asRecord(request.body),
      result,
      output: result.getResult(),
    };
  });
}

export function asRecord(value: unknown): Record<string, unknown> {
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);
  return Object.fromEntries(Object.entries(value ?? {}));
}

/** The only field that changes between runs when the provider sends no date. */
export function withoutCreated(output: Output): Omit<Output, "created"> {
  const { created, ...rest } = output;
  assert.equal(Number.isFinite(created), true, `created was ${created}`);
  return rest;
}

export async function thrownBy(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return assert.fail("Expected an error, but the call succeeded");
}

export type Failure = {
  error: LlmExeError<ErrorCodes>;
  code: string;
  category: string;
  message: string;
  context: Record<string, unknown>;
};

/** Runs something that must fail with a typed llm-exe error. */
export async function failureOf(run: () => unknown): Promise<Failure> {
  const error = await thrownBy(run);
  if (!isLlmExeError(error)) {
    return assert.fail(`Expected an LlmExeError, received ${inspect(error)}`);
  }
  return {
    error,
    code: error.code,
    category: error.category,
    message: error.message,
    context: asRecord(error.context ?? {}),
  };
}

const secretEnvNames = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
];

export function environmentSecrets(): string[] {
  return secretEnvNames.map((name) => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is not set by testing/setup.ts`);
    return value;
  });
}

/** Every way an error can end up in a log, a response body or a bug tracker. */
function renderings(error: unknown): Record<string, string> {
  const own = error instanceof Error ? error : new Error("not an error");
  return {
    message: own.message,
    stack: own.stack ?? "",
    json: JSON.stringify(error) ?? "",
    serialized: JSON.stringify(serializeLlmExeError(error)),
    "serialized with stack": JSON.stringify(
      serializeLlmExeError(error, { includeStack: true }),
    ),
    "log form": formatLlmExeErrorForLog(error),
    // Reaches the context and the whole cause chain, hidden fields included.
    inspected: inspect(error, { depth: 20, showHidden: true, getters: true }),
  };
}

export function assertNoSecrets(
  error: unknown,
  metadata: unknown,
  moreSecrets: string[] = [],
): void {
  const secrets = [...environmentSecrets(), ...moreSecrets];
  const texts = {
    ...renderings(error),
    metadata: inspect(metadata, { depth: 20, showHidden: true }),
  };
  const leaks = Object.entries(texts).flatMap(([where, text]) =>
    secrets
      .filter((secret) => text.includes(secret))
      .map((secret) => `${where} contains ${secret.slice(0, 8)}...`),
  );
  assert.deepEqual(leaks, []);
}

/** Collects what a console method or process warning printed during a run. */
export async function capturedWarnings<T>(
  run: () => Promise<T> | T,
): Promise<{ value: T; warnings: Error[] }> {
  const warnings: Error[] = [];
  const listen = (warning: Error) => warnings.push(warning);
  process.on("warning", listen);
  try {
    const value = await run();
    // process.emitWarning delivers on the next tick.
    await new Promise((resolve) => setImmediate(resolve));
    return { value, warnings };
  } finally {
    process.off("warning", listen);
  }
}

export async function capturedConsole<T>(
  method: "log" | "warn" | "error" | "debug",
  run: () => Promise<T> | T,
): Promise<{ value: T; lines: string[] }> {
  const original = console[method];
  const lines: string[] = [];
  console[method] = (...parts: unknown[]) => {
    lines.push(
      parts
        .map((part) => (typeof part === "string" ? part : inspect(part)))
        .join(" "),
    );
  };
  try {
    return { value: await run(), lines };
  } finally {
    console[method] = original;
  }
}

export const openAiReply = (
  message: Record<string, unknown> = { role: "assistant", content: "Hi" },
  finishReason = "stop",
): WireReply => ({
  body: {
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 1760000000,
    model: "replying-model",
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  },
});

export const anthropicReply = (
  content: unknown[] = [{ type: "text", text: "Hi" }],
  stopReason = "end_turn",
): WireReply => ({
  body: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "replying-model",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 3, output_tokens: 2 },
  },
});

export const geminiReply = (
  parts: unknown[] = [{ text: "Hi" }],
  finishReason = "STOP",
): WireReply => ({
  body: {
    candidates: [
      { content: { parts, role: "model" }, finishReason, index: 0 },
    ],
    usageMetadata: {
      promptTokenCount: 3,
      candidatesTokenCount: 2,
      totalTokenCount: 5,
    },
    modelVersion: "replying-model",
    responseId: "resp-1",
  },
});

export const llamaReply = (
  generation = "Hi",
  stopReason = "stop",
): WireReply => ({
  body: {
    generation,
    prompt_token_count: 3,
    generation_token_count: 2,
    stop_reason: stopReason,
  },
});

/** Ollama streams by default: one JSON object per line. */
export const ollamaReply = (
  chunks: string[] = ["H", "i"],
  last: Record<string, unknown> = {},
): WireReply => ({
  headers: { "content-type": "application/x-ndjson" },
  body: [
    ...chunks.map((content) => ({
      model: "replying-model",
      created_at: "2026-01-02T03:04:05.000Z",
      message: { role: "assistant", content },
      done: false,
    })),
    {
      model: "replying-model",
      created_at: "2026-01-02T03:04:05.000Z",
      message: { role: "assistant", content: "" },
      done: true,
      done_reason: "stop",
      prompt_eval_count: 3,
      eval_count: 2,
      ...last,
    },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n"),
});
