import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildCandidate, fetchMirror, installApp } from "./candidate.ts";
import { cacheDir, mustRun, pool, root, run } from "./process.ts";
import { consumerTypeChecks, runScenarios, scenarioChecks, typesStage } from "./stages.ts";
import type { Check } from "./stages.ts";

/**
 * Proves the gate notices real breakage. Every past fix is undone on today's
 * llm-exe, one at a time, which puts the original bug back. Then PR desk runs
 * on that build. llm-exe's own tests are left out, because each fix shipped
 * with a test that would catch it.
 */

type Fix = { number: number; title: string; mergedAt: string; commit: string };
type Outcome = "caught" | "missed" | "overlaps" | "no build";
type Catch = { by: "types" | "app" | "contract"; check: string; detail: string };
type BugResult = Fix & { outcome: Outcome; catches: Catch[] };

const mirror = join(cacheDir, "llm-exe.git");
const workers = 2;

/** Left out: the check for it was written after reading llm-exe's own test. */
const notBlind = [969];

async function listFixes(): Promise<Fix[]> {
  const query = await mustRun(
    "gh",
    ["pr", "list", "--repo", "llm-exe/llm-exe", "--state", "merged", "--limit", "300", "--search", "base:development merged:>2026-06-01 fix in:title", "--json", "number,title,mergedAt,mergeCommit,files"],
    // Only gh gets the token. On your own machine it has its own login.
    { cwd: root, env: process.env.GH_TOKEN ? { GH_TOKEN: process.env.GH_TOKEN } : {} },
  );
  const pulls = JSON.parse(query) as {
    number: number;
    title: string;
    mergedAt: string;
    mergeCommit: { oid: string };
    files: { path: string }[];
  }[];
  return pulls
    .filter(({ title, number }) => title.startsWith("fix") && !notBlind.includes(number))
    .filter(({ files }) =>
      files.some(({ path }) => path.startsWith("src/") && !path.endsWith(".test.ts")),
    )
    .map(({ number, title, mergedAt, mergeCommit }) => ({ number, title, mergedAt, commit: mergeCommit.oid }));
}

/** One copy of llm-exe and of the app, for one worker to break and check. */
type Lane = { app: string; source: string; repository: string };

/**
 * Names the repository on every call. Building runs llm-exe's packages in the
 * source folder, and git would obey any settings they left in a .git there.
 */
const inLane = ({ source, repository }: Lane, args: string[]) => [
  `--git-dir=${repository}`,
  `--work-tree=${source}`,
  ...args,
];

/** Puts one bug back. False when later work changed the same lines. */
async function undo(fix: Fix, lane: Lane): Promise<boolean> {
  const git = (args: string[]) => mustRun("git", inLane(lane, args), { cwd: lane.source });
  await git(["reset", "-q", "--hard"]);
  const patch = spawnSync(
    "git",
    [`--git-dir=${mirror}`, "diff", `${fix.commit}^1`, fix.commit, "--", "src", ":(exclude)*.test.ts"],
    { encoding: "utf8", maxBuffer: 100_000_000 },
  ).stdout;
  const applied = spawnSync("git", inLane(lane, ["apply", "-R", "--3way", "-"]), {
    cwd: lane.source,
    input: patch,
  });
  if (applied.status === 0) return true;
  await git(["reset", "-q", "--hard"]);
  return false;
}

async function checkBuild(app: string) {
  const [types, desk, surface] = await Promise.all([
    Promise.all([typesStage(app).then(({ checks }) => checks), consumerTypeChecks(app)]).then((all) => all.flat()),
    runScenarios(app, { folder: "desk" }).then((results) => scenarioChecks(results).checks).catch(broken),
    runScenarios(app, { folder: "surface" }).then((results) => scenarioChecks(results).checks).catch(broken),
  ]);
  return { types, app: desk, contract: surface };
}

const broken = (error: unknown): Check[] => [
  { name: "Scenarios start", status: "fail", detail: error instanceof Error ? error.message : String(error) },
];

const failures = (checks: Check[]) => checks.filter(({ status }) => status === "fail");

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    part: { type: "string" },
    name: { type: "string", default: "bugs" },
  },
});

await fetchMirror();
const base = await buildCandidate("development");
const installed = await installApp(base, "bugs-app");
const only = values.only?.split(",").map(Number);
const [part = 1, parts = 1] = (values.part ?? "1/1").split("/").map(Number);
const fixes = (await listFixes())
  .filter(({ number }) => !only || only.includes(number))
  .filter((_, index) => index % parts === part - 1);

const lanes = await Promise.all(
  Array.from({ length: workers }, async (_, index): Promise<Lane> => {
    const home = join(cacheDir, `lane-${index}`);
    await rm(home, { recursive: true, force: true });
    await mkdir(home, { recursive: true });
    await mustRun("git", [`--git-dir=${mirror}`, "worktree", "prune"], { cwd: root });
    // Copy on write where the disk can, so a full node_modules costs no time.
    const copy = process.platform === "darwin" ? ["-cR"] : ["-R", "--reflink=auto"];
    await mustRun("cp", [...copy, installed, join(home, "app")], { cwd: root });
    await mustRun("cp", [...copy, base.source, join(home, "source")], { cwd: root });
    // The copied .git file still points at the original worktree. Give each
    // lane a repository of its own, borrowing objects from the mirror.
    const lane = { app: join(home, "app"), source: join(home, "source"), repository: join(home, "repository") };
    await rm(join(lane.source, ".git"));
    await mustRun("git", ["init", "-q", "--bare", lane.repository], { cwd: home });
    await writeFile(join(lane.repository, "objects/info/alternates"), `${join(mirror, "objects")}\n`);
    await mustRun("git", inLane(lane, ["reset", "-q", base.sha.length < 40 ? (await mustRun("git", [`--git-dir=${mirror}`, "rev-parse", base.sha], { cwd: root })).trim() : base.sha]), { cwd: lane.source });
    return lane;
  }),
);

// Nothing undone. If this fails, a "catch" below would mean nothing.
const control = await checkBuild(lanes[0]?.app ?? installed);
const controlFailures = Object.values(control).flatMap(failures);
if (controlFailures.length > 0) {
  console.error(`Unmodified development already fails ${controlFailures.length} checks, so catches can't be trusted:`);
  for (const { name, detail } of controlFailures.slice(0, 15)) console.error(`  ${name}\n    ${detail?.slice(0, 200) ?? ""}`);
  process.exit(2);
}

const fresh = await pool(fixes, workers, async (fix, slot): Promise<BugResult> => {
  const lane = lanes[slot];
  if (!lane) throw new Error(`No lane ${slot}`);
  if (!(await undo(fix, lane))) return { ...fix, outcome: "overlaps", catches: [] };
  const built = await run("npm", ["run", "-s", "build:package"], { cwd: lane.source, untrusted: { writes: [lane.source] } });
  if (!built.ok) return { ...fix, outcome: "no build", catches: [] };
  await cp(join(lane.source, "dist"), join(lane.app, "node_modules/llm-exe/dist"), { recursive: true });
  const checks = await checkBuild(lane.app);
  const catches = (["types", "app", "contract"] as const).flatMap((by) =>
    failures(checks[by]).map(({ name, detail }) => ({ by, check: name, detail: (detail ?? "").slice(0, 300) })),
  );
  const outcome = catches.length > 0 ? "caught" : "missed";
  console.log(`  ${outcome === "caught" ? "caught" : "MISSED"}  #${fix.number}  ${fix.title.slice(0, 90)}${catches[0] ? `\n            ${catches[0].by}: ${catches[0].check.slice(0, 110)}` : ""}`);
  return { ...fix, outcome, catches };
});

// A run of some fixes updates the report and keeps the rest, as long as they
// were measured on the same llm-exe.
const file = join(root, `reports/${values.name}.json`);
const earlier = existsSync(file)
  ? (JSON.parse(await readFile(file, "utf8")) as { summary: { llmExe: string }; results: BugResult[] })
  : null;
const kept = earlier?.summary.llmExe === base.sha
  ? earlier.results.filter(({ number }) => !fresh.some((result) => result.number === number))
  : [];
const results = [...kept, ...fresh].sort((a, b) => a.number - b.number);

const count = (outcome: Outcome) => results.filter((result) => result.outcome === outcome).length;
const testable = count("caught") + count("missed");
const byApp = results.filter(({ catches }) => catches.some(({ by }) => by === "app")).length;
const summary = {
  ranAt: new Date().toISOString(),
  llmExe: base.sha,
  fixes: results.length,
  testable,
  caught: count("caught"),
  caughtByApp: byApp,
  overlaps: count("overlaps"),
  noBuild: count("no build"),
};
await mkdir(join(root, "reports"), { recursive: true });
await writeFile(file, `${JSON.stringify({ summary, results }, null, 2)}\n`);
console.log(`\nCaught ${summary.caught} of ${testable} bugs put back (${byApp} by the app itself).`);
console.log(`${summary.overlaps} could not be undone cleanly and ${summary.noBuild} did not build, so they were not counted.`);
