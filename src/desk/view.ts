import { stripVTControlCharacters } from "node:util";
import type { Answer } from "./ask.ts";
import type { Duplicate } from "./duplicates.ts";
import type { Failure } from "./failures.ts";
import type { LedgerReport } from "./ledger.ts";
import type { PanelResult } from "./panel.ts";
import type { PlanStep } from "./plan.ts";
import type { PullRequest, Queue } from "./queue.ts";
import type { Preparation, Triage } from "./triage.ts";

/**
 * Titles, diffs and model replies are untrusted. Control characters in them
 * could move the cursor or hide text in a terminal.
 */
export const printable = (text: string): string =>
  stripVTControlCharacters(text).replace(/[^\P{C}\n\t]/gu, "");

const shorten = (text: string, width: number) =>
  text.length > width ? `${text.slice(0, width - 3)}...` : text;

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

const bullets = (lines: string[]) => lines.map((line) => `  - ${line}`);

export function checksLine({ checks }: PullRequest): string {
  if (checks.failed > 0) return `${checks.failed} failing`;
  if (checks.pending > 0) return `${checks.pending} running`;
  return checks.passed > 0 ? "passing" : "no CI";
}

const reviewWords: Record<PullRequest["review"], string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes asked",
  REVIEW_REQUIRED: "needs review",
  NONE: "no review",
};

export function queueView(queue: Queue, reviews: Triage[]): string {
  const riskOf = new Map(reviews.map(({ number, risk }) => [number, risk]));
  const rows = queue.pullRequests.map((item) => {
    const risk = riskOf.get(item.number);
    return [
      `#${item.number}`.padEnd(6),
      (item.draft ? "draft" : reviewWords[item.review]).padEnd(13),
      checksLine(item).padEnd(10),
      (risk === undefined ? "-" : `risk ${risk}`).padEnd(8),
      shorten(item.title, 70),
    ].join("  ");
  });
  return printable(
    [
      `${queue.repo}: ${plural(queue.pullRequests.length, "open pull request")} on ${queue.takenAt}`,
      "",
      ...rows,
    ].join("\n"),
  );
}

export function triageView(title: string, triage: Triage): string {
  return printable(
    [
      `#${triage.number} ${title}`,
      `  ${triage.kind} in ${triage.area}, risk ${triage.risk}/10, ${triage.breaking ? "BREAKS users" : "safe for users"}`,
      `  ${triage.summary}`,
      ...bullets(triage.reasons),
    ].join("\n"),
  );
}

export function preparationView(preparation: Preparation): string {
  const { release, repro } = preparation;
  return printable(
    [
      "Read first:",
      ...bullets(preparation.readFirst),
      "Facts:",
      ...bullets(preparation.facts.map(({ key, value }) => `${key}: ${value}`)),
      "Check by hand:",
      ...bullets(preparation.checkByHand),
      `Release: ${release.semver}${release.needsDocs === "yes" ? ", needs docs" : ""}. ${release.releaseNote}`,
      `Script to try it (written by the ${repro.from}):`,
      ...repro.code.trimEnd().split("\n").map((line) => `    ${line}`),
    ].join("\n"),
  );
}

export function panelView({ votes, absent, outcome }: PanelResult): string {
  return printable(
    [
      outcome
        ? `Panel says ${outcome.verdict} (${Math.round(outcome.agreement * 100)}% agree)`
        : "Nobody on the panel answered",
      ...bullets(
        votes.map(({ provider, model, verdict, reason }) => `${provider} (${model}): ${verdict}. ${reason}`),
      ),
      ...bullets(
        absent.map(({ provider, failure }) => `${provider}: absent. ${failure.summary}`),
      ),
    ].join("\n"),
  );
}

export function duplicatesView(duplicates: Duplicate[]): string {
  if (duplicates.length === 0) return "No two pull requests do the same job";
  return printable(
    duplicates
      .map(
        ({ left, right, keep, why, similarity }) =>
          `#${left} and #${right} do the same job (similarity ${similarity}). Keep #${keep}: ${why}`,
      )
      .join("\n"),
  );
}

export function answerView({ text, sources, complete }: Answer): string {
  return printable(
    [
      text,
      sources.length > 0
        ? `Looked at ${sources.map((source) => `#${source}`).join(", ")}`
        : "Answered without looking anything up",
      ...(complete ? [] : ["Stopped at the lookup limit, so this may be partial"]),
    ].join("\n"),
  );
}

const verdictWords: Record<PlanStep["verdict"], string> = {
  merge: "MERGE",
  review: "REVIEW",
  hold: "HOLD",
};

export function planView(steps: PlanStep[]): string {
  return printable(
    steps
      .map(({ position, number, title, verdict, reasons, rebaseAfter }) =>
        [
          `${String(position).padStart(2)}. ${verdictWords[verdict].padEnd(6)} #${number} ${shorten(title, 70)}`,
          `            ${reasons.join(", ")}`,
          ...(verdict !== "hold" && rebaseAfter.length > 0
            ? [`            shares files with ${rebaseAfter.map((earlier) => `#${earlier}`).join(", ")}, so expect a rebase`]
            : []),
        ].join("\n"),
      )
      .join("\n"),
  );
}

export function costView({ totals, entries }: LedgerReport): string {
  const failed = entries.filter(({ outcome }) => outcome === "failed").length;
  return `${plural(totals.calls, "call")}, ${totals.inputTokens} tokens in, ${totals.outputTokens} out, about $${totals.usd.toFixed(4)}${failed > 0 ? `, ${failed} failed` : ""}`;
}

export const failureView = ({ code, summary, advice }: Failure): string =>
  printable(`${summary}\n${advice}\n(${code})`);
