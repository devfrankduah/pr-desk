import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildCandidate, dropOldBuilds, fetchMirror, installApp } from "./candidate.ts";
import { runGate } from "./gate.ts";
import { root } from "./process.ts";
import type { StageResult } from "./stages.ts";
import { acceptSurface, readSurface } from "./surface.ts";

const usage = `Proves a build of llm-exe is safe to merge.

  npm run gate                       check development
  npm run gate -- 1062               check PR 1062 merged into development
  npm run gate -- 1062 1061 1060     check several, one after another
  npm run gate -- 1060+1061+1062     check them merged together, in that order
  npm run gate -- v3.0.7             check a tag, branch or commit
  npm run gate -- accept             accept development's public API as the new baseline

  --quick     skip llm-exe's own tests
  --verbose   list every check, not only the problems

Exits 1 when any check fails.`;

const color = (code: number, text: string) =>
  process.stdout.isTTY ? `\u001b[${code}m${text}\u001b[0m` : text;
const labels = {
  pass: () => color(32, "pass"),
  fail: () => color(31, "FAIL"),
  warn: () => color(33, "warn"),
  skip: () => color(90, "skip"),
};

function print(result: StageResult, verbose: boolean) {
  const seconds = `${(result.ms / 1000).toFixed(1)}s`;
  console.log(`  ${labels[result.status]()}  ${result.title.padEnd(32)} ${seconds.padStart(6)}  ${result.summary}`);
  for (const check of result.checks) {
    if (!verbose && check.status === "pass") continue;
    console.log(`        ${labels[check.status]()}  ${check.name}`);
    const detail = check.detail?.split("\n").slice(0, 6).join("\n              ");
    if (detail) console.log(`              ${detail}`);
  }
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    quick: { type: "boolean", default: false },
    verbose: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(usage);
} else if (positionals[0] === "accept") {
  await fetchMirror();
  const candidate = await buildCandidate("development");
  const surface = await readSurface(candidate, await installApp(candidate));
  await acceptSurface(surface, join(root, "gate/surface.json"));
  console.log(`Accepted ${Object.values(surface).flat().length} public names from ${candidate.sha}`);
} else {
  await dropOldBuilds();
  let blocked = 0;
  for (const ref of positionals.length > 0 ? positionals : ["development"]) {
    console.log(`\n${color(1, `llm-exe ${ref}`)}`);
    const report = await runGate(ref, {
      ownTests: !values.quick,
      onStage: (result) => print(result, values.verbose),
    });
    if (report.verdict === "blocked") blocked += 1;
    const verdict = report.verdict === "safe" ? color(32, "Safe to merge") : color(31, "Do not merge");
    console.log(`\n  ${verdict}: ${report.label} (${(report.ms / 1000).toFixed(0)}s)`);
  }
  process.exitCode = blocked > 0 ? 1 : 0;
}
