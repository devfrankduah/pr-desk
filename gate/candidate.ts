import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, mustRun, root, run, sandboxProblem } from "./process.ts";

/** A build of llm-exe, packed exactly as npm would receive it. */
export type Candidate = {
  ref: string;
  label: string;
  sha: string;
  fork: boolean;
  /** Checkout the build came from. */
  source: string;
  tarball: string;
  /** Same code built with a source map, used only to measure coverage. */
  mappedDist: string;
  /** The commit of development it was merged into, or null for anything else. */
  mergedInto: string | null;
  changedFiles: string[];
};

const mirror = join(cacheDir, "llm-exe.git");
const repoUrl = "https://github.com/llm-exe/llm-exe";
const identity = [
  "-c",
  "user.name=pr-desk-gate",
  "-c",
  "user.email=gate@localhost",
];

export class MergeConflict extends Error {}

const git = (args: string[], cwd = mirror) => mustRun("git", args, { cwd });

export async function fetchMirror(): Promise<void> {
  if (!existsSync(mirror)) {
    await mustRun("git", ["clone", "-q", "--mirror", repoUrl, mirror], {
      cwd: root,
    });
    return;
  }
  await git(["fetch", "-q", "--prune", "origin"]);
}

/** Each build takes about 200 MB. Those older than a day are dropped. */
export async function dropOldBuilds(): Promise<void> {
  const folder = join(cacheDir, "candidates");
  if (!existsSync(folder)) return;
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of await readdir(folder)) {
    const { mtimeMs } = await stat(join(folder, name));
    if (mtimeMs < dayAgo) await rm(join(folder, name), { recursive: true, force: true });
  }
}

async function headOf(ref: string): Promise<string> {
  const { ok, output } = await run(
    "git",
    ["rev-parse", "--verify", "-q", `${ref}^{commit}`],
    { cwd: mirror },
  );
  if (!ok) throw new Error(`llm-exe has no ref called ${ref}`);
  return output.trim();
}

/**
 * True when no branch or tag holds the commit, so nobody with write access put
 * it there. GitHub keeps fork commits in the same repository, under refs/pull.
 */
export async function isFromFork(commit: string, repository = mirror): Promise<boolean> {
  const refs = await git(
    ["for-each-ref", "--count=1", `--contains=${commit}`, "refs/heads/", "refs/tags/"],
    repository,
  );
  return refs.trim() === "";
}

/**
 * `1062` is a pull request merged into development, because the merged result
 * is what ships. `1060+1062` merges both, in that order. Anything else is a
 * branch, tag or commit.
 */
export async function buildCandidate(ref: string): Promise<Candidate> {
  const base = await headOf("refs/heads/development");
  if (!/^\d{1,6}(\+\d{1,6})*$/.test(ref)) {
    const sha = await headOf(ref);
    return prepare({ ref, label: ref, fork: await isFromFork(sha), base: sha, merges: [] });
  }
  const pulls = await Promise.all(
    ref.split("+").map(async (number) => {
      const head = await headOf(`refs/pull/${number}/head`);
      return { number, head, fork: await isFromFork(head) };
    }),
  );
  const names = pulls.map(({ number }) => `#${number}`);
  return prepare({
    ref,
    label: `PR ${names.join(", ")} merged into development`,
    fork: pulls.some(({ fork }) => fork),
    base,
    merges: pulls,
  });
}

async function prepare(plan: {
  ref: string;
  label: string;
  fork: boolean;
  base: string;
  merges: { number: string; head: string }[];
}): Promise<Candidate> {
  const problem = plan.fork ? sandboxProblem() : null;
  if (problem) {
    throw new Error(
      `${plan.label} comes from a fork, and this machine can't sandbox it: ${problem}. Refusing to run it.`,
    );
  }
  const heads = plan.merges.map(({ head }) => head);
  // Asked of the mirror, because a build could edit the settings git reads in
  // its own checkout.
  const changed = await Promise.all(
    heads.map((head) => git(["diff", "--name-only", "-z", `${plan.base}...${head}`])),
  );
  const merged =
    heads.length > 1 ? createHash("sha256").update(heads.join()).digest("hex") : (heads[0] ?? "");
  const sha = [plan.base, merged].filter(Boolean).map((id) => id.slice(0, 9)).join("+");
  const home = join(cacheDir, "candidates", sha);
  const candidate: Candidate = {
    ref: plan.ref,
    label: plan.label,
    sha,
    fork: plan.fork,
    source: join(home, "source"),
    tarball: join(home, "llm-exe.tgz"),
    mappedDist: join(home, "mapped"),
    mergedInto: heads.length > 0 ? plan.base : null,
    changedFiles: [...new Set(changed.flatMap((files) => files.split("\0").filter(Boolean)))],
  };
  if (existsSync(join(home, "ready"))) return candidate;

  await rm(home, { recursive: true, force: true });
  await mkdir(home, { recursive: true });
  await git(["worktree", "prune"]);
  await git(["worktree", "add", "-q", "--detach", candidate.source, plan.base]);
  for (const { number, head } of plan.merges) {
    const result = await run("git", [...identity, "merge", "-q", "--no-edit", head], {
      cwd: candidate.source,
    });
    if (!result.ok) {
      throw new MergeConflict(`#${number} has conflicts:\n${result.output.trim()}`);
    }
  }
  await mustRun(...npmDownload(candidate.source, ["ci"], "npm-source"));
  await pack(candidate.source, home, candidate.mappedDist);
  await writeFile(join(home, "ready"), "");
  return candidate;
}

/**
 * An npm command that needs the network, which therefore has to run none of the
 * candidate's code. Install scripts are off, and so is the .npmrc setting that
 * names the program to use as git. It is boxed all the same, because `npm ci`
 * empties whatever folder a committed node_modules link points to.
 *
 * A pull request's .npmrc can also send downloads through its own server. The
 * lockfile catches that in `npm ci`, but PR desk's own install has no lockfile,
 * so the two never share a cache.
 */
export function npmDownload(
  folder: string,
  args: string[],
  cache: "npm-source" | "npm-app",
): Parameters<typeof run> {
  const cacheFolder = join(cacheDir, cache);
  return [
    "npm",
    [...args, "--ignore-scripts", "--git=git", "--no-audit", "--no-fund", "--prefer-offline", "--loglevel=error"],
    {
      cwd: folder,
      env: { npm_config_cache: cacheFolder },
      untrusted: { writes: [folder, cacheFolder], network: true },
    },
  ];
}

/**
 * Each step can write only what it makes. The packed tarball and the "ready"
 * file are out of reach of the build, which could otherwise leave a link there
 * for the gate to follow.
 */
export async function pack(
  source: string,
  home: string,
  mappedDist: string | null,
): Promise<void> {
  if (mappedDist) {
    await mustRun(
      "npm",
      ["run", "-s", "build:package", "--", "--sourcemap", "--out-dir", mappedDist],
      { cwd: source, untrusted: { writes: [source, mappedDist] } },
    );
  }
  await mustRun("npm", ["run", "-s", "build:package"], {
    cwd: source,
    untrusted: { writes: [source] },
  });
  const folder = join(home, "packed");
  await mustRun("npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", folder], {
    cwd: source,
    untrusted: { writes: [folder] },
  });
  const packed = (await readdir(folder)).find((file) =>
    /^llm-exe-.*\.tgz$/.test(file),
  );
  if (!packed) throw new Error("npm pack produced no tarball");
  await rename(join(folder, packed), join(home, "llm-exe.tgz"));
}

/** Copies of PR desk with one build of llm-exe installed from its tarball. */
export async function installApp(
  candidate: Candidate,
  name = "app",
): Promise<string> {
  const app = join(cacheDir, "candidates", candidate.sha, name);
  await rm(app, { recursive: true, force: true });
  await mkdir(app, { recursive: true });
  for (const entry of ["src", "scenarios", "types", "testing", "gate", "fixtures", "tsconfig.json"]) {
    await cp(join(root, entry), join(app, entry), { recursive: true });
  }
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as { dependencies: Record<string, string> };
  manifest.dependencies["llm-exe"] = `file:${candidate.tarball}`;
  await writeFile(join(app, "package.json"), JSON.stringify(manifest, null, 2));
  await mustRun(...npmDownload(app, ["install", "--no-package-lock"], "npm-app"));
  return app;
}
