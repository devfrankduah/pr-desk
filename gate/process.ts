import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const cacheDir = join(root, ".cache");

export type RunResult = {
  ok: boolean;
  code: number | null;
  output: string;
  ms: number;
};

type RunOptions = {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** For code or files from the candidate build, which a stranger may have written. */
  untrusted?: Box;
};

/** The folders boxed code may write to, made if missing, and whether it gets the network. */
export type Box = { writes: string[]; network?: boolean };

/** Not the whole prefix, which can be a folder like ~/.local that also holds passwords. */
const nodeFolders = [
  dirname(process.execPath),
  join(dirname(process.execPath), "../lib/node_modules"),
];

/**
 * A pull request's build and tests are someone else's code running on this
 * machine. They read the system's programs and .cache, write to the folders
 * they are given, and reach no network and nothing else in the home folder.
 */
function boxCommand(cwd: string, { writes, network = false }: Box): string[] {
  const reads = [cacheDir, cwd, ...nodeFolders];
  return process.platform === "darwin"
    ? macBox(reads, writes, network)
    : linuxBox(cwd, reads, writes, network);
}

const foldersAbove = (path: string): string[] =>
  dirname(path) === path ? [] : [dirname(path), ...foldersAbove(dirname(path))];

function macBox(reads: string[], writes: string[], network: boolean): string[] {
  const quote = (path: string) => JSON.stringify(path);
  const folders = (paths: string[]) => paths.map((path) => `(subpath ${quote(path)})`).join(" ");
  const parents = [...new Set([...reads, ...writes].flatMap(foldersAbove))];
  const profile = [
    "(version 1)",
    "(allow default)",
    network ? "" : "(deny network*)",
    // `open` asks the system to start a program, which then runs outside the box.
    "(deny mach-lookup)",
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    `(deny file-read* (subpath ${quote(realpathSync(homedir()))}))`,
    `(allow file-read* ${folders([...reads, ...writes])})`,
    // Finding a real path means asking about each folder above it. Build tools
    // also look there for a package.json, and stop when they can see it exists
    // but can't read it.
    `(allow file-read-metadata ${parents.map((path) => `(literal ${quote(path)})`).join(" ")})`,
    `(allow file-read* ${parents.map((path) => `(literal ${quote(join(path, "package.json"))})`).join(" ")})`,
    "(deny file-write*)",
    `(allow file-write* (literal "/dev/null") ${folders(writes)})`,
  ];
  return ["/usr/bin/sandbox-exec", "-p", profile.join("\n")];
}

/**
 * Starts from an empty file system and adds what the step needs, so the rest of
 * the machine isn't there to protect. It has a process list of its own too, and
 * everything it started ends with it.
 */
function linuxBox(cwd: string, reads: string[], writes: string[], network: boolean): string[] {
  const bind = (how: string, paths: string[]) => paths.flatMap((path) => [how, path, path]);
  return [
    "bwrap",
    "--unshare-all",
    "--unshare-user",
    // The workflows let every program make namespaces. Not from in here.
    "--disable-userns",
    "--die-with-parent",
    "--new-session",
    ...bind("--ro-bind-try", ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"]),
    // On most systems /etc/resolv.conf is a link to a file outside /etc.
    ...(network ? ["--share-net", ...bind("--ro-bind-try", [realpathSync("/etc/resolv.conf")])] : []),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    ...bind("--ro-bind-try", reads),
    ...bind("--bind", writes),
    // Last, because the folders above are made on it.
    "--remount-ro",
    "/",
    "--chdir",
    cwd,
    "--",
  ];
}

let problem: string | null | undefined;

/**
 * Why this machine can't box untrusted code, or null when it can. Found out by
 * trying: Ubuntu lets you install bubblewrap and then blocks what it needs.
 */
export function sandboxProblem(): string | null {
  if (problem === undefined) problem = trySandbox();
  return problem;
}

function trySandbox(): string | null {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return `there is no sandbox for ${process.platform}`;
  }
  const [file = "", ...args] = boxCommand(dirname(process.execPath), { writes: [] });
  const { status, error, stderr } = spawnSync(file, [...args, "node", "--version"], {
    env: minimalEnv(),
    encoding: "utf8",
    timeout: 10_000,
  });
  if (status === 0) return null;
  return error?.message ?? (stderr.trim() || `${file} exited with ${status}`);
}

const passedThroughEnv = ["HOME", "TMPDIR", "LANG", "USER", "SHELL"];

function minimalEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of passedThroughEnv) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  // The Node running the gate comes first. A version manager's own shortcuts
  // live in the home folder, where boxed code can't see them.
  const PATH = `${dirname(process.execPath)}:${process.env.PATH ?? ""}`;
  return { ...env, PATH, NO_COLOR: "1", CI: "1", ...extra };
}

export async function run(
  command: string,
  args: string[],
  { cwd, env = {}, timeoutMs = 300_000, untrusted }: RunOptions,
): Promise<RunResult> {
  for (const folder of untrusted?.writes ?? []) mkdirSync(folder, { recursive: true });
  if (!untrusted || sandboxProblem()) return start(command, args, { cwd, env, timeoutMs });

  // The home and temp folders it sees are its own, and gone when it ends.
  const temp = realpathSync(await mkdtemp(join(tmpdir(), "pr-desk-box-")));
  try {
    // The sandbox compares real paths, and on macOS the temp folder is a link.
    const writes = [...untrusted.writes.map((folder) => realpathSync(folder)), temp];
    const [file = "", ...boxArgs] = boxCommand(realpathSync(cwd), { ...untrusted, writes });
    return await start(file, [...boxArgs, command, ...args], {
      cwd,
      env: { HOME: temp, TMPDIR: temp, ...env },
      timeoutMs,
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function start(
  file: string,
  args: string[],
  { cwd, env, timeoutMs }: { cwd: string; env: Record<string, string>; timeoutMs: number },
): Promise<RunResult> {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      env: minimalEnv(env),
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let output = "";
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => {
      output += `\nStopped after ${timeoutMs / 1000}s`;
      // The whole group, or jest and node:test workers outlive their parent.
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    }, timeoutMs);
    const finish = (code: number | null) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        code,
        output,
        ms: Math.round(performance.now() - started),
      });
    };
    child.on("error", (error) => {
      output += error.message;
      finish(null);
    });
    child.on("close", finish);
  });
}

export async function mustRun(
  command: string,
  args: string[],
  options: RunOptions,
): Promise<string> {
  const result = await run(command, args, options);
  if (!result.ok) {
    throw new Error(
      `${command} ${args.join(" ")} failed\n${result.output.slice(-3000)}`,
    );
  }
  return result.output;
}

/** Runs tasks a few at a time and keeps the results in order. */
export async function pool<T, R>(
  items: readonly T[],
  size: number,
  task: (item: T, slot: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async (_, slot) => {
      while (next < items.length) {
        const index = next++;
        const item = items[index] as T;
        results[index] = await task(item, slot);
      }
    }),
  );
  return results;
}
