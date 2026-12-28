import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildCandidate, fetchMirror, installApp, MergeConflict } from "./candidate.ts";
import type { Candidate } from "./candidate.ts";
import { changeChecks, isLibraryCode } from "./changes.ts";
import { root } from "./process.ts";
import {
  coverageStage,
  didNotRun,
  useMappedBuild,
  ownTestsStage,
  outputFolder,
  packageStage,
  runScenarios,
  scenarioChecks,
  stage,
  surfaceStage,
  typesStage,
} from "./stages.ts";
import type { Check, StageResult } from "./stages.ts";

export type GateReport = {
  ref: string;
  label: string;
  sha: string;
  fork: boolean;
  verdict: "safe" | "blocked";
  startedAt: string;
  ms: number;
  stages: StageResult[];
};

/** What a pull request can change: whether PR desk compiles, and each scenario. */
const comparable = (types: Pick<StageResult, "checks">, scenarios: Check[]): Check[] => [
  {
    name: "PR desk compiles against the published types",
    status: types.checks.some(({ status }) => status === "fail") ? "fail" : "pass",
  },
  ...scenarios,
];

/** One result for each commit, because every pull request in a run shares it. */
const developmentChecks = new Map<string, Promise<Check[]>>();

function checksWithout(commit: string): Promise<Check[]> {
  const known = developmentChecks.get(commit);
  if (known) return known;
  const checks = (async () => {
    const app = await installApp(await buildCandidate(commit), "development");
    return comparable(await typesStage(app), scenarioChecks(await runScenarios(app)).checks);
  })();
  developmentChecks.set(commit, checks);
  return checks;
}

/** Lines of llm-exe that must run. Raise it as coverage grows, never lower it. */
const coverageFloor = 92;

export async function runGate(
  ref: string,
  { ownTests = true, onStage }: { ownTests?: boolean; onStage?: (result: StageResult) => void } = {},
): Promise<GateReport> {
  const started = performance.now();
  const startedAt = new Date().toISOString();
  const stages: StageResult[] = [];
  const report = async (result: Promise<StageResult>) => {
    const done = await result;
    stages.push(done);
    onStage?.(done);
    return done;
  };

  let candidate: Candidate | null = null;
  let app = "";
  await report(
    stage("build", "Build and install like a user", async () => {
      await fetchMirror();
      try {
        candidate = await buildCandidate(ref);
      } catch (error) {
        if (!(error instanceof MergeConflict)) throw error;
        return {
          checks: [{ name: "Merges into development", status: "fail", detail: error.message }],
          summary: "Conflicts with development",
        };
      }
      app = await installApp(candidate);
      return {
        checks: [{ name: "Merges, builds, packs and installs", status: "pass", detail: candidate.sha }],
        summary: candidate.sha,
      };
    }),
  );

  const built = candidate as Candidate | null;
  if (built && app) {
    // Package and types read the untouched tarball, so they go before the
    // scenarios, which swap in the same build with a source map attached.
    const [types] = await Promise.all([
      report(stage("types", "Types", () => typesStage(app))),
      report(stage("package", "Package", () => packageStage(built, app))),
      report(stage("surface", "Public API", () => surfaceStage(built, app))),
    ]);
    if (ownTests) await report(stage("own", "llm-exe's own tests", () => ownTestsStage(built)));
    await useMappedBuild(built, app);
    const coverageDir = join(outputFolder(app), "v8");
    await rm(coverageDir, { recursive: true, force: true });
    const desk = await report(
      stage("app", "PR desk, end to end", async () => scenarioChecks(await runScenarios(app, { folder: "desk", coverageDir }))),
    );
    const contract = await report(
      stage("contract", "Every feature, end to end", async () => scenarioChecks(await runScenarios(app, { folder: "surface", coverageDir }))),
    );
    await report(stage("coverage", "How much of llm-exe ran", () => coverageStage(built, coverageDir, coverageFloor)));
    const { mergedInto, changedFiles } = built;
    if (mergedInto && ![types, desk, contract].some(didNotRun)) {
      await report(
        stage("changes", "What this changes", async () =>
          changeChecks(
            await checksWithout(mergedInto),
            comparable(types, [...desk.checks, ...contract.checks]),
            changedFiles.filter(isLibraryCode),
          ),
        ),
      );
    }
  }

  const result: GateReport = {
    ref,
    label: built?.label ?? ref,
    sha: built?.sha ?? "",
    fork: built?.fork ?? false,
    verdict: stages.some(({ status }) => status === "fail") ? "blocked" : "safe",
    startedAt,
    ms: Math.round(performance.now() - started),
    stages,
  };
  const folder = join(root, "reports");
  await mkdir(folder, { recursive: true });
  const name = ref.replace(/[^\w.-]+/g, "-").replace(/^-/, "");
  await writeFile(join(folder, `gate-${name}.json`), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
