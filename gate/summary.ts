import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GateReport } from "./gate.ts";
import { root } from "./process.ts";
import type { BugReport } from "./report.ts";

/**
 * Names and errors come from the build under test. As code, with no backtick or
 * line break of their own, they can't turn into links, pictures or headings.
 */
const code = (text: string) => `\`${text.replace(/[`\s]+/g, " ").trim().slice(0, 300) || " "}\``;

const words = { pass: "Pass", fail: "**Fail**", warn: "Warning", skip: "Skipped" };

export function gateSummary(report: GateReport): string {
  const seconds = (ms: number) => `${Math.round(ms / 1000)}s`;
  const problems = report.stages.flatMap(({ checks }) => checks.filter(({ status }) => status === "fail"));
  const shown = problems.slice(0, 30);
  return [
    `## ${report.verdict === "safe" ? "Safe to merge" : "Do not merge"}: ${code(report.label)}`,
    "",
    "| Stage | Result | Time | |",
    "|---|---|---|---|",
    ...report.stages.map(({ title, status, ms, summary }) => `| ${title} | ${words[status]} | ${seconds(ms)} | ${summary} |`),
    ...(shown.length > 0 ? ["", "What failed:", ""] : []),
    ...shown.map(({ name, detail }) => `- ${code(name)}${detail ? `: ${code(detail)}` : ""}`),
    ...(problems.length > shown.length ? [`- and ${problems.length - shown.length} more, in the uploaded report`] : []),
    "",
  ].join("\n");
}

export function bugSummary({ summary, results }: BugReport): string {
  const missed = results.filter(({ outcome }) => outcome === "missed");
  return [
    `## Caught ${summary.caught} of ${summary.testable} bugs put back`,
    "",
    ...missed.map(({ number, title }) => `- Missed [#${number}](https://github.com/llm-exe/llm-exe/pull/${number}): ${code(title)}`),
    `- ${summary.overlaps} could not be undone cleanly and ${summary.noBuild} did not build, so they were not counted`,
    "",
  ].join("\n");
}

if (import.meta.main) {
  const folder = join(root, "reports");
  const files = existsSync(folder) ? readdirSync(folder) : [];
  const read = <T>(file: string): T => JSON.parse(readFileSync(join(folder, file), "utf8")) as T;
  const parts = [
    ...files.filter((file) => /^gate-.*\.json$/.test(file)).map((file) => gateSummary(read<GateReport>(file))),
    ...files.filter((file) => file === "bugs.json").map((file) => bugSummary(read<BugReport>(file))),
  ];
  console.log(parts.join("\n") || "Nothing was checked. The log says why.");
}
