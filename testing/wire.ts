import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

/**
 * Everything llm-exe sends or receives goes through global fetch. This module
 * is the only thing allowed to replace it:
 *
 *   cassette(name)     real provider traffic, recorded once and replayed free
 *   scripted(replies)  replies written by hand, for failures that can't be
 *                      recorded on demand (429s, null tool calls, bad JSON)
 *
 * Replay checks both directions. A changed request body fails the scenario
 * even when the reply would still parse.
 */

export type WireCall = {
  method: string;
  url: string;
  headerNames: string[];
  /** Which key went out in which header, by name: "x-api-key: [ANTHROPIC_API_KEY]". */
  credentials: string[];
  body: unknown;
};

export type WireReply = {
  status?: number;
  headers?: Record<string, string>;
  /** Objects are sent as JSON. Strings are sent as they are. */
  body: unknown;
  delayMs?: number;
  /** The connection closes before the body has arrived. */
  dropped?: boolean;
};

export type Wire = {
  readonly calls: WireCall[];
  /** Fails on a request that differs from the recording, or was never made. */
  assertClean(): void;
  restore(): void;
};

type Exchange = { request: WireCall; reply: Required<Omit<WireReply, "delayMs" | "dropped">> };
type ScriptedReply = WireReply | Error | ((call: WireCall) => WireReply | Error);

const cassetteDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/cassettes",
);

export const wireMode: "replay" | "record" =
  process.env.DESK_WIRE === "record" ? "record" : "replay";

const realFetch = globalThis.fetch;

/** Recording costs money, so a loop that won't stop is cut off here. */
const recordLimit = Number(process.env.DESK_RECORD_LIMIT ?? 20);
let recordedCalls = 0;
let failedCalls = 0;

/** True once a provider refused a call, so no snapshot is saved from it. */
export const recordingFailed = (): boolean => failedCalls > 0;
const isSecretName = (name: string) =>
  /(_API_KEY|_TOKEN|SECRET_ACCESS_KEY|ACCESS_KEY_ID)$/.test(name);

function redact(text: string): string {
  let safe = text;
  for (const name of Object.keys(process.env).filter(isSecretName)) {
    const value = process.env[name];
    if (value && value.length >= 8) safe = safe.replaceAll(value, `[${name}]`);
  }
  return safe.replace(/([?&]key=)[^&"\s]+/g, "$1[redacted]");
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function toCall(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
): Promise<WireCall> {
  const request = new Request(input, init);
  const text = redact(await request.text());
  return {
    method: request.method,
    url: redact(request.url),
    headerNames: [...request.headers.keys()].sort(),
    credentials: ["authorization", "x-api-key", "x-goog-api-key"].flatMap((name) => {
      const value = request.headers.get(name);
      // AWS signatures change with the clock.
      if (value === null || value.startsWith("AWS4-")) return [];
      return [`${name}: ${redact(value)}`];
    }),
    body: parseBody(text),
  };
}

function toResponse(reply: WireReply): Response {
  const isText = typeof reply.body === "string";
  const text = isText ? (reply.body as string) : JSON.stringify(reply.body);
  return new Response(
    reply.dropped ? cutConnection(text) : text,
    {
      status: reply.status ?? 200,
      headers: {
        "content-type": isText ? "text/plain" : "application/json",
        ...reply.headers,
      },
    },
  );
}

/** Half the body, then the error Node gives when a server hangs up. */
function cutConnection(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    pull(controller) {
      if (controller.desiredSize === null) return;
      controller.enqueue(bytes.slice(0, Math.ceil(bytes.length / 2)));
      controller.error(new TypeError("terminated"));
    },
  });
}

/** First path where two JSON values differ, so a failure names the field. */
function firstDifference(
  expected: unknown,
  received: unknown,
  path = "body",
): string {
  if (isDeepStrictEqual(expected, received)) return "";
  const bothObjects =
    typeof expected === "object" &&
    typeof received === "object" &&
    expected !== null &&
    received !== null;
  if (bothObjects) {
    const left = expected as Record<string, unknown>;
    const right = received as Record<string, unknown>;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const found = firstDifference(left[key], right[key], `${path}.${key}`);
      if (found) return found;
    }
  }
  const show = (value: unknown) =>
    (JSON.stringify(value) ?? "undefined").slice(0, 160);
  return `${path}: recorded ${show(expected)}, sent ${show(received)}`;
}

function install(handler: typeof fetch): () => void {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = previous;
  };
}

export function blockNetwork(): void {
  install(async (input) => {
    const url = redact(new Request(input).url);
    throw new Error(`Network blocked: no cassette or script covers ${url}`);
  });
}

export function cassette(name: string): Wire {
  const file = join(cassetteDir, `${name}.json`);
  return wireMode === "record" ? recordTo(file) : replayFrom(file);
}

function recordTo(file: string): Wire {
  const exchanges: Exchange[] = [];
  const calls: WireCall[] = [];
  const failed: string[] = [];
  const restore = install(async (input, init) => {
    const request = await toCall(input, init);
    calls.push(request);
    // A local model can take more memory than the whole machine has.
    if (new URL(request.url).hostname === "localhost") {
      throw new Error("Script local model replies instead of recording them");
    }
    if (++recordedCalls > recordLimit) {
      // Counts as a failure, or the calls made so far would be saved as if they
      // were the whole recording.
      failedCalls += 1;
      failed.push(`Stopped recording after ${recordLimit} calls. DESK_RECORD_LIMIT raises that.`);
      throw new Error(failed.at(-1));
    }
    const response = await realFetch(input, init);
    const text = redact(await response.clone().text());
    const headers: Record<string, string> = {};
    // Only the headers llm-exe reads. Others carry organization and
    // request identifiers that don't belong in a fixture.
    for (const header of ["content-type", "retry-after"]) {
      const value = response.headers.get(header);
      if (value) headers[header] = value;
    }
    if (!response.ok) {
      failedCalls += 1;
      failed.push(`${response.status} from ${request.url}: ${text.slice(0, 300)}`);
    }
    exchanges.push({
      request,
      reply: { status: response.status, headers, body: parseBody(text) },
    });
    return response;
  });
  return {
    calls,
    assertClean() {
      // The app recovers from provider errors, so a scenario can pass on a
      // recording of nothing but failures.
      if (failed.length > 0) throw new Error(`Not recorded:\n${failed.join("\n")}`);
    },
    restore() {
      restore();
      if (failed.length > 0) return;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(exchanges, null, 2)}\n`);
    },
  };
}

function replayFrom(file: string): Wire {
  if (!existsSync(file)) throw new Error(`No recording at ${file}`);
  const exchanges = JSON.parse(readFileSync(file, "utf8")) as Exchange[];
  const unused = new Set(exchanges);
  const problems: string[] = [];
  const calls: WireCall[] = [];
  const restore = install(async (input, init) => {
    const call = await toCall(input, init);
    calls.push(call);
    const sameUrl = [...unused].filter(
      ({ request }) =>
        request.url === call.url && request.method === call.method,
    );
    // Matched by content, not by position, because a panel of providers is
    // called in parallel and finishes in any order.
    const match = sameUrl.find(({ request }) =>
      isDeepStrictEqual(request.body, call.body),
    );
    if (!match) {
      const nearest = sameUrl[0];
      problems.push(
        nearest
          ? `${call.method} ${call.url} changed. ${firstDifference(nearest.request.body, call.body)}`
          : `${call.method} ${call.url} was never recorded`,
      );
      // Still answer when we can, so one changed field reports as itself
      // instead of as a chain of retries.
      if (!nearest) throw new Error(problems.at(-1));
      unused.delete(nearest);
      return toResponse(nearest.reply);
    }
    const missing = match.request.headerNames.filter(
      (header) => !call.headerNames.includes(header),
    );
    if (missing.length > 0) {
      problems.push(`${call.url} no longer sends ${missing.join(", ")}`);
    }
    if (!isDeepStrictEqual(match.request.credentials, call.credentials)) {
      problems.push(
        `${call.url} got a different key. Recorded ${match.request.credentials.join(", ")}, sent ${call.credentials.join(", ")}`,
      );
    }
    unused.delete(match);
    return toResponse(match.reply);
  });
  return {
    calls,
    assertClean() {
      const never = [...unused].map(
        ({ request }) => `${request.method} ${request.url} was never called`,
      );
      const all = [...problems, ...never];
      if (all.length > 0) throw new Error(`Wire changed:\n${all.join("\n")}`);
    },
    restore,
  };
}

export function scripted(replies: ScriptedReply[]): Wire {
  const calls: WireCall[] = [];
  const queue = [...replies];
  const problems: string[] = [];
  const restore = install(async (input, init) => {
    const call = await toCall(input, init);
    calls.push(call);
    const next = queue.shift();
    if (next === undefined) {
      problems.push(`Unexpected extra call to ${call.url}`);
      throw new Error(problems.at(-1));
    }
    const reply = typeof next === "function" ? next(call) : next;
    if (reply instanceof Error) throw reply;
    if (reply.delayMs) await wait(reply.delayMs, init?.signal);
    return toResponse(reply);
  });
  return {
    calls,
    assertClean() {
      if (queue.length > 0) problems.push(`${queue.length} replies never used`);
      if (problems.length > 0) throw new Error(problems.join("\n"));
    },
    restore,
  };
}

function wait(ms: number, signal: AbortSignal | null | undefined) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });
}
