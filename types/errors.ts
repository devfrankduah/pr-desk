import { LlmExeError, isLlmExeError, serializeLlmExeError } from "llm-exe";
import type {
  ErrorCategory,
  ErrorCodes,
  ErrorContextByCode,
  NormalizedProviderError,
  ProviderErrorContext,
} from "llm-exe";
import type { Equal, Expect, IsAny } from "./_assert.ts";

const error = new LlmExeError("No number", {
  code: "parser.parse_failed",
  context: { parser: "number" },
});

export type ErrorTypes = [
  Expect<Equal<typeof error.code, "parser.parse_failed">>,
  Expect<Equal<typeof error.category, "parser">>,
  Expect<Equal<typeof error.name, "LlmExeError">>,
  Expect<Equal<typeof error.cause, unknown>>,
  Expect<
    Equal<
      typeof error.context,
      ErrorContextByCode["parser.parse_failed"] | undefined
    >
  >,
  Expect<Equal<keyof ErrorContextByCode, ErrorCodes>>,
  // Every code starts with a category, and every category has a code.
  Expect<
    Equal<
      ErrorCodes extends `${infer Category}.${string}` ? Category : never,
      ErrorCategory
    >
  >,
  Expect<Equal<IsAny<ReturnType<typeof serializeLlmExeError>>, false>>,
  Expect<Equal<ReturnType<typeof error.toJSON>["code"], "parser.parse_failed">>,
  Expect<
    Equal<
      ErrorContextByCode["llm.provider_rate_limited"],
      ProviderErrorContext
    >
  >,
  Expect<
    Equal<
      ProviderErrorContext["providerError"],
      NormalizedProviderError | undefined
    >
  >,
  Expect<Equal<NormalizedProviderError["retryAfterMs"], number | undefined>>,
];

/** The guard has to narrow the code, and the context with it. */
export function retryDelay(thrown: unknown): number | undefined {
  if (isLlmExeError(thrown, "llm.provider_rate_limited")) {
    const code: "llm.provider_rate_limited" = thrown.code;
    return code && thrown.context?.providerError?.retryAfterMs;
  }
  if (isLlmExeError(thrown, ["request.timeout", "request.http_error"])) {
    const code: "request.timeout" | "request.http_error" = thrown.code;
    return code.length;
  }
  return undefined;
}

export function errorMisuse(thrown: unknown) {
  // @ts-expect-error not an error code
  isLlmExeError(thrown, "parser.failed");
  // @ts-expect-error an error needs a code
  new LlmExeError("Oops");
}
