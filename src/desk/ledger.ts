import type {
  BaseLlm,
  ExecutionContext,
  ExecutorExecutionMetadata,
  OutputUsage,
} from "llm-exe";
import { isLlmExeError } from "llm-exe";
import { BudgetReachedError } from "./errors.ts";
import type { DeskModel, Price } from "./models.ts";

export type LlmReply = Awaited<ReturnType<BaseLlm["call"]>>;
type ExecutorInfo = ExecutionContext["executor"];
type Execution = ExecutorExecutionMetadata<unknown, unknown, unknown, unknown>;

export type StepHook = (execution: Execution, executor: ExecutorInfo) => void;

export type Budget = { calls: number; usd: number };

export type JournalEntry = {
  step: string;
  traceId: string | null;
  outcome: "ok" | "failed";
  errorCode: string | null;
  /** Attempts that failed in a way worth retrying. */
  retries: number;
  inputTokens: number;
  outputTokens: number;
  usd: number;
  ms: number;
  /** Messages from listeners that threw. They never fail the step. */
  listenerErrors: string[];
};

export type Totals = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  usd: number;
};

export type StepEvent = {
  step: string;
  traceId: string | null;
  status: "done" | "failed";
  errorCode: string | null;
};
export type StepListener = (event: StepEvent) => void;

export type LedgerReport = { runId: string; totals: Totals; entries: JournalEntry[] };

export const defaultBudget: Budget = { calls: 60, usd: 0.05 };

// Low on purpose: code and JSON pack fewer characters into a token than prose.
const charactersPerToken = 3;

const costOf = (price: Price, input: number, output: number) =>
  (input * price.input + output * price.output) / 1_000_000;

const isReply = (value: unknown): value is LlmReply =>
  typeof value === "object" &&
  value !== null &&
  "getResult" in value &&
  typeof value.getResult === "function";

const tokens = (value: number | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

function retriesSoFar(executor: ExecutorInfo): number {
  // The docs list `llm` on hook metadata, but the published type leaves it
  // out, so it has to be read as unknown.
  if (!("llm" in executor)) return 0;
  const { llm } = executor;
  if (typeof llm !== "object" || llm === null || !("metrics" in llm)) return 0;
  const { metrics } = llm;
  if (typeof metrics !== "object" || metrics === null) return 0;
  return "total_call_retry" in metrics &&
    typeof metrics.total_call_retry === "number"
    ? metrics.total_call_retry
    : 0;
}

/**
 * Money and history for one run. `meter` guards every provider call and is the
 * only place money is counted. The hooks write the journal.
 */
export class Ledger {
  readonly runId: string;
  readonly budget: Budget;
  #totals: Totals = {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    usd: 0,
  };
  #reserved = 0;
  #entries: JournalEntry[] = [];
  #retriesSeen = new Map<DeskModel | undefined, number>();
  #onStep: StepListener;

  constructor(
    runId: string,
    budget: Budget = defaultBudget,
    onStep: StepListener = () => {},
  ) {
    this.runId = runId;
    this.budget = budget;
    this.#onStep = onStep;
  }

  report(): LedgerReport {
    return {
      runId: this.runId,
      totals: { ...this.#totals },
      entries: this.#entries.map((entry) => ({ ...entry })),
    };
  }

  traceFor(subject: string | number): string {
    return `${this.runId}/${subject}`;
  }

  /**
   * Runs one paid call. The worst case is set aside first, so calls running
   * side by side can't pass the limit together.
   */
  async spend<Reply>(
    price: Price,
    worstCase: { input: number; output: number },
    call: () => Promise<Reply>,
    usageOf: (reply: Reply) => OutputUsage,
  ): Promise<Reply> {
    const reservation = costOf(price, worstCase.input, worstCase.output);
    if (this.#totals.calls >= this.budget.calls) {
      throw new BudgetReachedError(
        `This run is limited to ${this.budget.calls} calls`,
        this.#totals,
      );
    }
    if (this.#totals.usd + this.#reserved + reservation > this.budget.usd) {
      throw new BudgetReachedError(
        `The next call could pass this run's $${this.budget.usd} limit`,
        this.#totals,
      );
    }
    this.#totals.calls += 1;
    this.#reserved += reservation;
    try {
      const reply = await call();
      const usage = usageOf(reply);
      this.#totals.inputTokens += tokens(usage.input_tokens);
      this.#totals.outputTokens += tokens(usage.output_tokens);
      this.#totals.cachedTokens += tokens(usage.cache_read_input_tokens);
      this.#totals.usd += costOf(
        price,
        tokens(usage.input_tokens),
        tokens(usage.output_tokens),
      );
      return reply;
    } catch (error) {
      // The provider can still bill a request we stopped waiting for.
      if (isLlmExeError(error, "request.timeout")) {
        this.#totals.usd += reservation;
      }
      throw error;
    } finally {
      this.#reserved -= reservation;
    }
  }

  meter(model: DeskModel): BaseLlm {
    const { llm, price, maxTokens } = model;
    return {
      getTraceId: () => llm.getTraceId(),
      withTraceId: (traceId) => llm.withTraceId(traceId),
      getMetadata: () => llm.getMetadata(),
      call: (messages, options, context) =>
        this.spend(
          price,
          {
            input: Math.ceil(
              (JSON.stringify(messages).length +
                JSON.stringify(options ?? {}).length) /
                charactersPerToken,
            ),
            output: maxTokens,
          },
          () => llm.call(messages, options, context),
          (reply) => reply.getResult().usage,
        ),
    };
  }

  /** Hooks for any executor. Pass the model it runs on, if it has one. */
  hooks(model?: DeskModel): Record<"onSuccess" | "onError" | "onComplete", StepHook> {
    const price = model?.price ?? { input: 0, output: 0 };
    return {
      onSuccess: (_execution, executor) => {
        this.#onStep(stepEvent(executor, "done", null));
      },
      onError: (execution, executor) => {
        this.#onStep(stepEvent(executor, "failed", execution.errorCode ?? null));
      },
      // Runs after success and failure, so each step is written exactly once.
      // A reply that failed to parse was still paid for and still counts.
      onComplete: (execution, executor) => {
        const usage = isReply(execution.handlerOutput)
          ? execution.handlerOutput.getResult().usage
          : undefined;
        const inputTokens = tokens(usage?.input_tokens);
        const outputTokens = tokens(usage?.output_tokens);
        const retries = retriesSoFar(executor);
        const before = this.#retriesSeen.get(model) ?? 0;
        this.#retriesSeen.set(model, retries);
        this.#entries.push({
          step: executor.name,
          traceId: executor.traceId ?? null,
          outcome: execution.error ? "failed" : "ok",
          errorCode: execution.errorCode ?? null,
          retries: Math.max(0, retries - before),
          inputTokens,
          outputTokens,
          usd: costOf(price, inputTokens, outputTokens),
          ms: (execution.end ?? 0) - (execution.start ?? 0),
          listenerErrors: (execution.hookErrors ?? []).map(
            ({ errorMessage }) => errorMessage,
          ),
        });
      },
    };
  }
}

export const stepEvent = (
  executor: ExecutorInfo,
  status: StepEvent["status"],
  errorCode: string | null,
): StepEvent => ({
  step: executor.name,
  traceId: executor.traceId ?? null,
  status,
  errorCode,
});
