import {
  formatLlmExeErrorForLog,
  isLlmExeError,
  serializeLlmExeError,
} from "llm-exe";
import { DeskError } from "./errors.ts";

export type Failure = {
  /** An llm-exe error code, or one of PR desk's own `desk.*` codes. */
  code: string;
  summary: string;
  advice: string;
  /** True when the same command could work later without a change. */
  tryAgain: boolean;
};

const seconds = (ms: number) => `${Math.max(1, Math.round(ms / 1000))}s`;

function explainLlmExeError(error: unknown): Failure | null {
  if (
    isLlmExeError(error, [
      "llm.provider_rate_limited",
      "embedding.provider_rate_limited",
    ])
  ) {
    const wait = error.context?.providerError?.retryAfterMs;
    return {
      code: error.code,
      summary: `${error.context?.provider ?? "The provider"} is rate limiting us`,
      advice: wait
        ? `It asked us to wait ${seconds(wait)}.`
        : "Wait a minute, or pick another provider with --model.",
      tryAgain: true,
    };
  }
  if (
    isLlmExeError(error, [
      "llm.provider_auth_failed",
      "embedding.provider_auth_failed",
    ])
  ) {
    return {
      code: error.code,
      summary: `${error.context?.provider ?? "The provider"} rejected the API key`,
      advice: "Check the key in your environment and its access to this model.",
      tryAgain: false,
    };
  }
  if (isLlmExeError(error, "configuration.missing_option")) {
    return {
      code: error.code,
      summary: error.message,
      advice: error.context?.resolution ?? "Set the missing option.",
      tryAgain: false,
    };
  }
  if (
    isLlmExeError(error, [
      "llm.provider_invalid_request",
      "embedding.provider_invalid_request",
    ])
  ) {
    return {
      code: error.code,
      summary: `${error.context?.provider ?? "The provider"} refused the request`,
      advice:
        error.context?.providerError?.message ??
        "The model name or an option is probably wrong.",
      tryAgain: false,
    };
  }
  if (
    isLlmExeError(error, [
      "llm.provider_unavailable",
      "embedding.provider_unavailable",
      "llm.provider_http_error",
      "embedding.provider_http_error",
    ])
  ) {
    return {
      code: error.code,
      summary: `Could not reach ${error.context?.provider ?? "the provider"}`,
      advice: error.context?.status
        ? `It answered with status ${error.context.status}.`
        : "Check that it is running and that you are online.",
      tryAgain: true,
    };
  }
  if (isLlmExeError(error, "llm.invalid_response_shape")) {
    return {
      code: error.code,
      summary: `${error.context?.provider ?? "The model"} sent no usable answer`,
      advice: error.message,
      tryAgain: true,
    };
  }
  if (isLlmExeError(error, "request.timeout")) {
    return {
      code: error.code,
      summary: `No answer within ${seconds(error.context?.timeout ?? 0)}`,
      advice: "The request was dropped, but the provider may still bill it.",
      tryAgain: true,
    };
  }
  if (isLlmExeError(error, "parser.schema_validation_failed")) {
    return {
      code: error.code,
      summary: "The model's answer is missing something we need",
      advice: error.message,
      tryAgain: true,
    };
  }
  if (isLlmExeError(error, ["parser.parse_failed", "parser.invalid_input"])) {
    const cutOff = ["length", "max_tokens"].includes(
      error.context?.stopReason ?? "",
    );
    return {
      code: error.code,
      summary: cutOff
        ? "The model ran out of room before it finished"
        : "The model did not answer in the format we asked for",
      advice: cutOff ? "Raise the token limit with --tokens." : error.message,
      tryAgain: !cutOff,
    };
  }
  if (isLlmExeError(error)) {
    return {
      code: error.code,
      summary: error.message,
      advice: "This looks like a problem in PR desk or llm-exe.",
      tryAgain: false,
    };
  }
  return null;
}

export function explainFailure(error: unknown): Failure {
  if (error instanceof DeskError) {
    const { code, message, advice, tryAgain } = error;
    return { code, summary: message, advice, tryAgain };
  }
  return (
    explainLlmExeError(error) ?? {
      code: "desk.unexpected",
      summary: error instanceof Error ? error.message : String(error),
      advice: "This is a bug in PR desk.",
      tryAgain: false,
    }
  );
}

/** What goes in a log file: one readable block and one JSON-safe record. */
export const failureForLog = (error: unknown) => ({
  text: formatLlmExeErrorForLog(error),
  record: serializeLlmExeError(error),
});
