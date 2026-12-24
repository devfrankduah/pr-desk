import { createCoreExecutor, createLlmExecutor } from "llm-exe";
import type { Desk } from "./desk.ts";
import { UnusableReplyError } from "./errors.ts";
import { planPrompt } from "./prompts.ts";
import { sharedFiles } from "./queue.ts";
import type { PullRequest } from "./queue.ts";

export type Verdict = "merge" | "review" | "hold";

export type PlanStep = {
  position: number;
  number: number;
  title: string;
  verdict: Verdict;
  reasons: string[];
  /** Earlier steps that change the same files. */
  rebaseAfter: number[];
};

export type RiskScore = { number: number; risk: number; breaking: boolean };
export type SameJob = { left: number; right: number; keep: number };

export type PlanRequest = {
  pullRequests: PullRequest[];
  risks: RiskScore[];
  duplicates: SameJob[];
};

/** Assumed for pull requests nobody has triaged yet. */
const unknownRisk = 5;
const verdictOrder: Record<Verdict, number> = { merge: 0, review: 1, hold: 2 };

function judge(
  pullRequest: PullRequest,
  breaking: boolean,
  duplicateOf: number | undefined,
): { verdict: Verdict; reasons: string[] } {
  const { checks, review } = pullRequest;
  const holds = [
    pullRequest.draft && "still a draft",
    checks.failed > 0 && `${checks.failed} failing in CI`,
    checks.pending > 0 && "CI still running",
    review === "CHANGES_REQUESTED" && "changes requested",
    pullRequest.mergeable === "CONFLICTING" && "has conflicts",
    duplicateOf !== undefined && `same job as #${duplicateOf}`,
  ].filter((reason) => reason !== false);
  if (holds.length > 0) return { verdict: "hold", reasons: holds };

  const questions = [
    review !== "APPROVED" && "needs a review",
    pullRequest.fork && "comes from a fork",
    checks.passed === 0 && "no CI results",
    breaking && "breaks users, so it needs a major version",
  ].filter((reason) => reason !== false);
  if (questions.length > 0) return { verdict: "review", reasons: questions };

  return { verdict: "merge", reasons: ["approved", "CI passed"] };
}

/** Pure rules, so the same queue always gives the same order. */
export function orderQueue({ pullRequests, risks, duplicates }: PlanRequest): {
  steps: PlanStep[];
} {
  const riskOf = new Map(risks.map((score) => [score.number, score]));
  const duplicateOf = new Map(
    duplicates.map(({ left, right, keep }) => [
      keep === left ? right : left,
      keep,
    ]),
  );
  const judged = pullRequests.map((pullRequest) => ({
    pullRequest,
    risk: riskOf.get(pullRequest.number)?.risk ?? unknownRisk,
    ...judge(
      pullRequest,
      riskOf.get(pullRequest.number)?.breaking ?? false,
      duplicateOf.get(pullRequest.number),
    ),
  }));
  judged.sort(
    (a, b) =>
      verdictOrder[a.verdict] - verdictOrder[b.verdict] ||
      a.risk - b.risk ||
      a.pullRequest.additions +
        a.pullRequest.deletions -
        (b.pullRequest.additions + b.pullRequest.deletions) ||
      a.pullRequest.number - b.pullRequest.number,
  );
  return {
    steps: judged.map(({ pullRequest, verdict, reasons }, index) => ({
      position: index + 1,
      number: pullRequest.number,
      title: pullRequest.title,
      verdict,
      reasons,
      rebaseAfter: judged
        .slice(0, index)
        .filter((earlier) => sharedFiles(earlier.pullRequest, pullRequest).length > 0)
        .map((earlier) => earlier.pullRequest.number),
    })),
  };
}

/** Runs the rules as an executor, so the plan is traced like every other step. */
export function planMerges(
  { ledger }: Pick<Desk, "ledger">,
  request: PlanRequest,
) {
  return createCoreExecutor(orderQueue, { hooks: ledger.hooks() }).execute(
    request,
    { traceId: ledger.traceFor("plan") },
  );
}

/** The model puts the order into words. Nothing it says can change the order. */
export async function explainPlan(
  { queue, model, ledger }: Desk,
  steps: PlanStep[],
): Promise<string> {
  const explanation = await createLlmExecutor(
    { name: "explain-plan", llm: ledger.meter(model), prompt: planPrompt() },
    { hooks: ledger.hooks(model) },
  ).execute({ repo: queue.repo, steps }, { traceId: ledger.traceFor("plan") });
  if (explanation.trim() === "") {
    throw new UnusableReplyError("The model gave no explanation");
  }
  return explanation.trim();
}
