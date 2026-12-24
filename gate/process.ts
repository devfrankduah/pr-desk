import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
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
  /** Runs code from the candidate build, which a stranger may have written. */
  untrusted?: boolean;
};

const sandboxExec = "/usr/bin/sandbox-exec";
export const canSandbox =
  process.platform === "darwin" && existsSync(sandboxExec);

/**
 * A pull request's build and tests are someone else's code running on this
 * machine. They get no network, no way to read credentials, and nowhere to
 * write except the cache.
 */
function sandboxProfile(): string {
  const home = homedir();
  const quote = (path: string) => JSON.stringify(path);
  const privateFolders = [
    ".aws",
    ".ssh",
    ".config",
    ".claude",
    ".codex",
    ".gnupg",
    ".docker",
    "Library/Keychains",
    "Library/Application Support",
    "Library/Cookies",
  ].map((folder) => `(subpath ${quote(join(home, folder))})`);
  const privateFiles = [".netrc", ".git-credentials", ".npmrc", ".zsh_history"]
    .map((file) => `(literal ${quote(join(home, file))})`);
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    `(deny file-read* ${[...privateFolders, ...privateFiles].join(" ")})`,
    `(deny file-write* (subpath ${quote(home)}))`,
    `(allow file-write* (subpath ${quote(cacheDir)}))`,
  ].join("\n");
}

const passedThroughEnv = ["PATH", "HOME", "TMPDIR", "LANG", "USER", "SHELL"];

function minimalEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of passedThroughEnv) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return { ...env, NO_COLOR: "1", CI: "1", ...extra };
}

export function run(
  command: string,
  args: string[],
  { cwd, env, timeoutMs = 300_000, untrusted = false }: RunOptions,
): Promise<RunResult> {
  const sandboxed = untrusted && canSandbox;
  const [file, fileArgs] = sandboxed
    ? [sandboxExec, ["-p", sandboxProfile(), command, ...args]]
    : [command, args];
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(file, fileArgs, {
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
