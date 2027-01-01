import { constants, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { entryPoints, isPublishedFile, moduleFiles } from "./build.ts";
import type { Manifest } from "./build.ts";
import { npmDownload } from "./candidate.ts";
import type { Candidate } from "./candidate.ts";
import { readCoverage } from "./coverage.ts";
import { root, run } from "./process.ts";
import { compareSurface, readSurface, unusedNames } from "./surface.ts";

export type Status = "pass" | "fail" | "warn" | "skip";
export type Check = { name: string; status: Status; detail?: string };
export type StageResult = {
  id: string;
  title: string;
  status: Status;
  summary: string;
  ms: number;
  checks: Check[];
};

export type ScenarioResult = {
  file: string;
  name: string;
  passed: boolean;
  todo: boolean | string;
  skipped: boolean;
  ms: number;
  error: string | null;
};

/** Starts the note on a known bug that this build fixes. */
export const fixedMark = "Marked as a known llm-exe bug, but it passes now.";

type KnownIssue = { check: string; reason: string };

/**
 * Bugs already in llm-exe. They stay visible without blocking every pull
 * request, and they speak up once fixed so the entry gets deleted.
 */
async function applyKnownIssues(checks: Check[]): Promise<Check[]> {
  const known = JSON.parse(
    await readFile(join(root, "gate/known-issues.json"), "utf8"),
  ) as KnownIssue[];
  return checks.map((check): Check => {
    const issue = known.find((entry) => entry.check === check.name);
    if (!issue) return check;
    return check.status === "fail"
      ? { ...check, status: "warn", detail: `Known: ${issue.reason} ${check.detail ?? ""}`.trim() }
      : { ...check, status: "warn", detail: "Fixed. Delete it from gate/known-issues.json." };
  });
}

const brokeSummary = "The stage itself broke";

/** True when a stage has no results of its own, only the reason it stopped. */
export const didNotRun = ({ summary }: StageResult): boolean => summary === brokeSummary;

const worst = (checks: Check[]): Status =>
  checks.some(({ status }) => status === "fail")
    ? "fail"
    : checks.some(({ status }) => status === "warn")
      ? "warn"
      : "pass";

export async function stage(
  id: string,
  title: string,
  work: () => Promise<{ checks: Check[]; summary: string }>,
): Promise<StageResult> {
  const started = performance.now();
  try {
    const result = await work();
    const checks = await applyKnownIssues(result.checks);
    const { summary } = result;
    return { id, title, status: worst(checks), summary, checks, ms: since(started) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      id,
      title,
      status: "fail",
      summary: brokeSummary,
      checks: [{ name: title, status: "fail", detail }],
      ms: since(started),
    };
  }
}

const since = (started: number) => Math.round(performance.now() - started);

const tsc = (app: string, args: string[]) =>
  run("node", [join(app, "node_modules/typescript/bin/tsc"), ...args], {
    cwd: app,
    untrusted: { writes: [] },
  });

const compareModuleKinds = `import(process.argv[1]).then((esm) => { const cjs = require(process.argv[1]); console.log(JSON.stringify([Object.keys(esm).filter((k) => k !== "default" && k !== "module.exports").sort(), Object.keys(cjs).sort()])) })`;

/**
 * Commands run through the link npm makes in node_modules/.bin. A command that
 * looks for files next to that link finds the project's own instead.
 */
export async function commandChecks({ bin = {}, version }: Manifest, app: string): Promise<Check[]> {
  return Promise.all(
    Object.keys(bin).map(async (command): Promise<Check> => {
      const { ok, output } = await run("node", [join(app, "node_modules/.bin", command), "--version"], {
        cwd: app,
        untrusted: { writes: [] },
      });
      return {
        name: `The ${command} command prints its own version`,
        status: ok && output.trim() === version ? "pass" : "fail",
        detail: `${output.trim().slice(-800) || "nothing"}, and the package is ${version}`,
      };
    }),
  );
}

/** What someone gets from `npm install llm-exe`. */
export async function packageStage(candidate: Candidate, app: string) {
  const installed = join(app, "node_modules/llm-exe");
  const checks: Check[] = [];

  const listed = await run("tar", ["-tzf", candidate.tarball], { cwd: app, untrusted: { writes: [] } });
  const strays = listed.output
    .trim()
    .split("\n")
    .map((file) => file.replace(/^package\//, ""))
    .filter((file) => !isPublishedFile(file));
  checks.push({
    name: "Tarball holds only the build, readme and license",
    status: strays.length === 0 ? "pass" : "fail",
    detail: strays.join(", "),
  });

  const manifest = JSON.parse(await readFile(join(installed, "package.json"), "utf8")) as Manifest;
  const entries = entryPoints(manifest);
  for (const entry of entries) {
    const named = entry === "llm-exe" ? "" : ` from ${entry}`;
    const loaded = await run("node", ["-e", compareModuleKinds, entry], { cwd: app, untrusted: { writes: [] } });
    if (loaded.ok) {
      const [esm, cjs] = JSON.parse(loaded.output) as [string[], string[]];
      checks.push({
        name: `import and require expose the same API${named}`,
        status: esm.join() === cjs.join() ? "pass" : "fail",
        detail: `${esm.length} with import, ${cjs.length} with require`,
      });
    } else {
      checks.push({
        name: `The package loads with import and require${named}`,
        status: "fail",
        detail: loaded.output.slice(-800),
      });
    }
  }
  checks.push(...(await commandChecks(manifest, app)));

  const declared = new Set(Object.keys(manifest.dependencies ?? {}));
  const dist = join(installed, "dist");
  const modules = await Promise.all((await moduleFiles(dist)).map((file) => readFile(join(dist, file), "utf8")));
  const bundle = modules.join("\n");
  const imported = [...bundle.matchAll(/^\s*(?:import|export)[^;]*?from\s*["']([^"'./][^"']*)["']|import\(["']([^"'./][^"']*)["']\)/gm)]
    .map((match) => (match[1] ?? match[2] ?? "").split("/"))
    .map(([scope = "", name]) => (scope.startsWith("@") ? `${scope}/${name}` : scope))
    .filter((name) => !name.startsWith("node:") && !builtinModules.includes(name));
  const undeclared = [...new Set(imported)].filter((name) => !declared.has(name));
  checks.push({
    name: "Every package the build imports is a declared dependency",
    status: undeclared.length === 0 ? "pass" : "fail",
    detail: undeclared.join(", ") || `${new Set(imported).size} imported`,
  });

  const [strict, types] = await Promise.all([
    strictInstallCheck(candidate, entries),
    consumerTypeChecks(app),
  ]);
  checks.push(strict, ...types);
  const failed = checks.filter(({ status }) => status === "fail").length;
  return {
    checks,
    summary: `${checks.length - failed} of ${checks.length} install checks passed`,
  };
}

/**
 * npm's flat node_modules hides a missing dependency, because some other
 * package usually brings it along. A linked install doesn't. It has to happen
 * outside this folder, or Node finds the missing package in a parent.
 */
async function strictInstallCheck(candidate: Candidate, entries: string[]): Promise<Check> {
  const name = "Loads when only its declared dependencies are installed";
  const folder = await mkdtemp(join(tmpdir(), "pr-desk-strict-"));
  try {
    await writeFile(join(folder, "package.json"), JSON.stringify({ name: "strict", version: "1.0.0", private: true }));
    const installed = await run(
      ...npmDownload(folder, ["install", candidate.tarball, "--install-strategy=linked"], "npm-app"),
    );
    if (!installed.ok) return { name, status: "fail", detail: installed.output.slice(-800) };
    const loaded = await run(
      "node",
      ["-e", `Promise.all(process.argv.slice(1).map((entry) => import(entry).then(() => require(entry)))).catch((error) => { console.log(error.message.split(" imported from")[0]); process.exit(1); })`, ...entries],
      { cwd: folder, untrusted: { writes: [] } },
    );
    return { name, status: loaded.ok ? "pass" : "fail", detail: loaded.output.trim() || undefined };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The published types have to work under each module setting people use. */
export async function consumerTypeChecks(app: string): Promise<Check[]> {
  const settings = [
    { name: "ES modules (NodeNext)", type: "module", module: "NodeNext", resolution: "NodeNext", target: "ES2022" },
    { name: "CommonJS (Node16)", type: "commonjs", module: "Node16", resolution: "Node16", target: "ES2022" },
    { name: "Bundlers (Vite, Next)", type: "module", module: "ESNext", resolution: "Bundler", target: "ES2022" },
    // Nothing newer than ES2020 is built in here, so llm-exe has to bring its own.
    { name: "Older projects (ES2020)", type: "commonjs", module: "CommonJS", resolution: "Node10", target: "ES2020" },
  ];
  const source = `import { createChatPrompt, createLlmExecutor, createParser, defineSchema, isLlmExeError, useLlm } from "llm-exe";
const executor = createLlmExecutor({
  llm: useLlm("openai.chat-mock.v1", { model: "mock" }),
  prompt: createChatPrompt<{ topic: string }>("Rate {{topic}}"),
  parser: createParser("json", { schema: defineSchema({ type: "object", properties: { score: { type: "number" } }, required: ["score"], additionalProperties: false }) }),
});
export async function rate(topic: string): Promise<number> {
  const { score } = await executor.execute({ topic });
  // @ts-expect-error a number is not a string
  const wrong: string = score;
  void wrong;
  return score;
}
export const cause = (thrown: unknown): unknown => (isLlmExeError(thrown) ? thrown.cause : undefined);
`;
  return Promise.all(
    settings.map(async (setting, index): Promise<Check> => {
      const folder = join(app, `consumer-${index}`);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "package.json"), JSON.stringify({ type: setting.type }));
      await writeFile(join(folder, "index.ts"), source);
      await writeFile(
        join(folder, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true, target: setting.target, lib: [setting.target, "DOM"], module: setting.module, moduleResolution: setting.resolution, types: [], skipLibCheck: false },
          files: ["index.ts"],
        }),
      );
      const result = await tsc(app, ["-p", folder]);
      return {
        name: `Types work for ${setting.name}`,
        status: result.ok ? "pass" : "fail",
        detail: result.ok ? undefined : result.output.slice(0, 800),
      };
    }),
  );
}

/** llm-exe's own suite, split so it finishes in the time of its slowest part. */
export async function ownTestsStage(candidate: Candidate, shards = 2) {
  const jest = join(candidate.source, "node_modules/jest/bin/jest.js");
  const inSource = { cwd: candidate.source, untrusted: { writes: [candidate.source] } };
  // Both parts share it, and no other candidate can plant compiled tests in it.
  const jestCache = join(candidate.source, "node_modules/.cache/jest");
  const [types, ...parts] = await Promise.all([
    run("npm", ["run", "-s", "typecheck"], inSource),
    ...Array.from({ length: shards }, (_, index) =>
      run(
        "node",
        ["--experimental-vm-modules", jest, "--config", "jest.config.ts", "--forceExit", "--maxWorkers=1", "--silent", `--cacheDirectory=${jestCache}`, `--shard=${index + 1}/${shards}`],
        inSource,
      ),
    ),
  ]);
  const count = (label: string, output: string) =>
    Number(new RegExp(`^Tests:.*?(\\d+) ${label}`, "m").exec(output)?.[1] ?? 0);
  const passed = parts.reduce((sum, { output }) => sum + count("passed", output), 0);
  const failed = parts.reduce((sum, { output }) => sum + count("failed", output), 0);
  const failures = parts.flatMap(({ output }) =>
    [...output.matchAll(/^\s+● (.+)$/gm)].map((match) => match[1] ?? ""),
  );
  const checks: Check[] = [
    {
      name: "llm-exe typechecks",
      status: types?.ok ? "pass" : "fail",
      detail: types?.ok ? undefined : types?.output.slice(0, 1200),
    },
    ...parts.map((part, index): Check => ({
      name: `llm-exe tests, part ${index + 1} of ${shards}`,
      status: part.ok && count("passed", part.output) > 0 ? "pass" : "fail",
      detail: part.ok ? `${count("passed", part.output)} passed` : part.output.slice(-1500),
    })),
    ...[...new Set(failures)].map((name): Check => ({ name, status: "fail" })),
  ];
  return {
    checks,
    summary: failed > 0 ? `${failed} failed, ${passed} passed` : `${passed} tests passed`,
  };
}

export async function typesStage(app: string) {
  const result = await tsc(app, ["--noEmit", "-p", "."]);
  const errors = result.output.split("\n").filter((line) => /error TS\d+/.test(line));
  const checks: Check[] = result.ok
    ? [{ name: "PR desk compiles against the published types", status: "pass" }]
    : errors.map((line) => ({ name: line.split(": error ")[0] ?? "tsc", status: "fail", detail: line }));
  return {
    checks: checks.length > 0 ? checks : [{ name: "tsc", status: "fail" as const, detail: result.output.slice(-800) }],
    summary: result.ok ? "No type errors" : `${errors.length} type errors`,
  };
}

/**
 * Where scenario runs leave their results. They can write here and not in the
 * app, so one run can't change the checks or the build that the next one uses.
 */
export const outputFolder = (app: string) => `${app}-output`;

export async function runScenarios(
  app: string,
  { folder = "**", coverageDir }: { folder?: string; coverageDir?: string } = {},
): Promise<ScenarioResult[]> {
  const output = outputFolder(app);
  const resultsFile = join(output, `results-${folder.replace(/\W/g, "") || "all"}.jsonl`);
  await rm(resultsFile, { force: true });
  const outcome = await run(
    "node",
    [
      "--import",
      "./testing/setup.ts",
      "--test",
      "--test-concurrency=4",
      "--test-reporter=./testing/reporter.ts",
      `--test-reporter-destination=${resultsFile}`,
      `scenarios/${folder}/*.test.ts`,
    ],
    {
      cwd: app,
      untrusted: { writes: [output] },
      timeoutMs: 180_000,
      env: coverageDir ? { NODE_V8_COVERAGE: coverageDir } : {},
    },
  );
  const lines = existsSync(resultsFile)
    ? // The run could have left a link to a private file in its place.
      (await readFile(resultsFile, { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NOFOLLOW }))
        .split("\n")
        .filter(Boolean)
    : [];
  if (lines.length === 0) {
    throw new Error(`No scenario ran.\n${outcome.output.slice(-2000)}`);
  }
  return lines.map((line) => {
    const result = JSON.parse(line) as ScenarioResult;
    return { ...result, file: relative(app, result.file).replace(/^.*scenarios\//, "scenarios/") };
  });
}

export function scenarioChecks(results: ScenarioResult[]) {
  const checks = results
    .filter(({ skipped }) => !skipped)
    .map((result): Check => {
      const name = `${result.file.replace(/^scenarios\/|\.test\.ts$/g, "")}: ${result.name}`;
      if (result.todo && result.passed) {
        return { name, status: "warn", detail: `${fixedMark} Remove the mark.` };
      }
      if (result.todo) {
        return { name, status: "pass", detail: `Known llm-exe bug: ${result.todo === true ? result.error : result.todo}` };
      }
      return { name, status: result.passed ? "pass" : "fail", detail: result.error ?? undefined };
    });
  const failed = checks.filter(({ status }) => status === "fail").length;
  const known = results.filter(({ todo, passed }) => todo && !passed).length;
  return {
    checks,
    summary: `${checks.length - failed} of ${checks.length} passed${known ? `, ${known} known bugs` : ""}`,
  };
}

/** Everything public is used somewhere, and nothing public moved unnoticed. */
export async function surfaceStage(candidate: Candidate, app: string) {
  const surface = await readSurface(candidate, app);
  const accepted = join(root, "gate/surface.json");
  const { added, removed } = await compareSurface(surface, accepted);
  // A brand new name can't be used here yet, so it only gets the warning below.
  const unused = (await unusedNames(surface, app)).filter((name) => !added.includes(name));
  const total = Object.values(surface).reduce((sum, names) => sum + names.length, 0);
  const checks: Check[] = [
    ...removed.map((name): Check => ({ name, status: "fail", detail: "Was public, now gone. Breaking change." })),
    ...added.map((name): Check => ({ name, status: "warn", detail: "New. Use it in a scenario, then run: npm run gate -- accept" })),
    ...unused.map((name): Check => ({ name, status: "fail", detail: "Public, but nothing here uses it." })),
    { name: "Public API compared with the accepted list", status: "pass", detail: `${total} names` },
  ];
  return {
    checks,
    summary: `${total - unused.length - added.length} of ${total} public names used${removed.length ? `, ${removed.length} removed` : ""}${added.length ? `, ${added.length} new` : ""}`,
  };
}

/** The same build with its source map, so coverage can name real files. */
export async function useMappedBuild(candidate: Candidate, app: string): Promise<void> {
  for (const file of await moduleFiles(candidate.mappedDist)) {
    await cp(join(candidate.mappedDist, file), join(app, "node_modules/llm-exe/dist", file));
  }
}

export async function coverageStage(candidate: Candidate, coverageDir: string, floor: number) {
  // A pull request that adds a feature lowers this without breaking anything.
  const isPullRequest = /^\d+(\+\d+)*$/.test(candidate.ref);
  const files = await readCoverage(coverageDir, candidate.mappedDist);
  const sum = (key: "covered" | "total") => files.reduce((all, file) => all + file[key], 0);
  const percent = (covered: number, total: number) => Math.floor((covered / total) * 1000) / 10;
  const overall = percent(sum("covered"), sum("total"));
  const checks: Check[] = [
    {
      name: `At least ${floor}% of llm-exe's lines run`,
      status: overall >= floor ? "pass" : isPullRequest ? "warn" : "fail",
      detail: `${overall}% of ${sum("total")} lines${overall < floor && isPullRequest ? ". It adds code that nothing here uses yet." : ""}`,
    },
    ...files
      .sort((a, b) => a.covered / a.total - b.covered / b.total)
      .map(({ file, covered, total, missed }): Check => ({
        name: file,
        status: "pass",
        detail: `${percent(covered, total)}% of ${total} lines${missed.length > 0 ? `, not run: ${missed.slice(0, 12).join(", ")}${missed.length > 12 ? " and more" : ""}` : ""}`,
      })),
  ];
  return { checks, summary: `${overall}% of ${sum("total").toLocaleString("en-US")} lines in ${files.length} files` };
}
