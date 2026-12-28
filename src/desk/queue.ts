import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { QueueError } from "./errors.ts";

export type ChangedFile = { path: string; additions: number; deletions: number };
export type Checks = { passed: number; failed: number; pending: number };
export type ReviewState =
  | "APPROVED"
  | "CHANGES_REQUESTED"
  | "REVIEW_REQUIRED"
  | "NONE";

export type PullRequest = {
  number: number;
  title: string;
  author: string;
  body: string;
  draft: boolean;
  review: ReviewState;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  additions: number;
  deletions: number;
  labels: string[];
  files: ChangedFile[];
  branch: string;
  fork: boolean;
  createdAt: string;
  updatedAt: string;
  checks: Checks;
};

export type Queue = {
  repo: string;
  takenAt: string;
  pullRequests: PullRequest[];
  /** Set when only the newest open pull requests were read. */
  partial?: true;
};

/** Resolves a diff by pull request number. Live queues fetch it on first use. */
export type DiffSource = (pullRequestNumber: number) => Promise<string>;
export type LoadedQueue = { queue: Queue; diffs: DiffSource };

/** Runs `gh` with these arguments and returns what it printed. */
export type GhRunner = (args: string[]) => Promise<string>;

type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function record(value: unknown, where: string): Fields {
  if (!isRecord(value)) throw new QueueError(`${where} should be an object`);
  return value;
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) throw new QueueError(`${where} should be a list`);
  return value;
}

function text(fields: Fields, key: string, where: string): string {
  const value = fields[key];
  if (typeof value !== "string") {
    throw new QueueError(`${where}.${key} should be text`);
  }
  return value;
}

function count(fields: Fields, key: string, where: string): number {
  const value = fields[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new QueueError(`${where}.${key} should be a whole number`);
  }
  return value;
}

function flag(fields: Fields, key: string, where: string): boolean {
  const value = fields[key];
  if (typeof value !== "boolean") {
    throw new QueueError(`${where}.${key} should be true or false`);
  }
  return value;
}

/** Goes into prompts, links and file names, so nothing else may pass. */
function repository(name: string): string {
  if (!/^[\w.-]+\/[\w.-]+$/.test(name) || name.startsWith("-")) {
    throw new QueueError(`"${name}" is not an owner/name repository`);
  }
  return name;
}

function reviewState(value: unknown): ReviewState {
  switch (value) {
    case "APPROVED":
    case "CHANGES_REQUESTED":
    case "REVIEW_REQUIRED":
      return value;
    default:
      return "NONE";
  }
}

const mergeableState = (value: unknown): PullRequest["mergeable"] =>
  value === "MERGEABLE" || value === "CONFLICTING" ? value : "UNKNOWN";

function changedFile(value: unknown, where: string): ChangedFile {
  const fields = record(value, where);
  return {
    path: text(fields, "path", where),
    additions: count(fields, "additions", where),
    deletions: count(fields, "deletions", where),
  };
}

function savedPullRequest(value: unknown, index: number) {
  const where = `pullRequests[${index}]`;
  const fields = record(value, where);
  const checks = record(fields.checks, `${where}.checks`);
  const pullRequest: PullRequest = {
    number: count(fields, "number", where),
    title: text(fields, "title", where),
    author: text(fields, "author", where),
    body: text(fields, "body", where),
    draft: flag(fields, "draft", where),
    review: reviewState(fields.review),
    mergeable: mergeableState(fields.mergeable),
    additions: count(fields, "additions", where),
    deletions: count(fields, "deletions", where),
    labels: list(fields.labels, `${where}.labels`).map(String),
    files: list(fields.files, `${where}.files`).map((file, position) =>
      changedFile(file, `${where}.files[${position}]`),
    ),
    branch: text(fields, "branch", where),
    fork: flag(fields, "fork", where),
    createdAt: text(fields, "createdAt", where),
    updatedAt: text(fields, "updatedAt", where),
    checks: {
      passed: count(checks, "passed", `${where}.checks`),
      failed: count(checks, "failed", `${where}.checks`),
      pending: count(checks, "pending", `${where}.checks`),
    },
  };
  // The copy kept for --offline has no diffs, because only paid commands read them.
  const diff = fields.diff === undefined ? undefined : text(fields, "diff", where);
  return { pullRequest, diff };
}

export function parseSavedQueue(value: unknown): LoadedQueue {
  const fields = record(value, "queue");
  const saved = list(fields.pullRequests, "pullRequests").map(savedPullRequest);
  const diffs = new Map(
    saved.map(({ pullRequest, diff }) => [pullRequest.number, diff]),
  );
  if (diffs.size !== saved.length) {
    throw new QueueError("The queue lists the same pull request twice");
  }
  return {
    queue: {
      repo: repository(text(fields, "repo", "queue")),
      takenAt: text(fields, "takenAt", "queue"),
      pullRequests: saved.map(({ pullRequest }) => pullRequest),
      ...(fields.partial === true ? { partial: true } : {}),
    },
    diffs: async (number) => {
      const diff = diffs.get(number);
      if (diff === undefined) throw new QueueError(`No diff for #${number}`);
      return diff;
    },
  };
}

export const defaultQueueFile = fileURLToPath(
  new URL("../../fixtures/queue.json", import.meta.url),
);

export async function loadSavedQueue(
  file = defaultQueueFile,
): Promise<LoadedQueue> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch (cause) {
    throw new QueueError(`Could not read a queue from ${file}`, { cause });
  }
  return parseSavedQueue(value);
}

const run = promisify(execFile);
const ghCli: GhRunner = async (args) => {
  try {
    const { stdout } = await run("gh", args, {
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
      timeout: 60_000,
    });
    return stdout;
  } catch (cause) {
    if (isRecord(cause) && cause.code === "ENOENT") {
      throw new QueueError(
        "Reading GitHub needs the gh CLI. Install it from https://cli.github.com and run: gh auth login",
        { cause },
      );
    }
    // What gh said, or why it didn't run. The message repeats the whole command.
    const said = isRecord(cause) && typeof cause.stderr === "string" ? cause.stderr.trim() : "";
    throw new QueueError(`gh ${args.slice(0, 2).join(" ")} failed: ${said || String(cause)}`, {
      cause,
    });
  }
};

const liveFields = [
  "number",
  "title",
  "author",
  "body",
  "isDraft",
  "reviewDecision",
  "mergeable",
  "additions",
  "deletions",
  "labels",
  "files",
  "headRefName",
  "isCrossRepository",
  "createdAt",
  "updatedAt",
  "statusCheckRollup",
];

function countChecks(rollup: unknown, where: string): Checks {
  const checks: Checks = { passed: 0, failed: 0, pending: 0 };
  for (const entry of list(rollup ?? [], `${where}.statusCheckRollup`)) {
    const check = record(entry, `${where}.statusCheckRollup`);
    // Check runs report `conclusion`, older commit statuses report `state`.
    const outcome = check.conclusion || check.state;
    if (outcome === "SUCCESS" || outcome === "NEUTRAL") checks.passed += 1;
    else if (outcome === "SKIPPED") continue;
    else if (!outcome || outcome === "PENDING" || outcome === "EXPECTED") {
      checks.pending += 1;
    } else checks.failed += 1;
  }
  return checks;
}

function livePullRequest(value: unknown, index: number): PullRequest {
  const where = `gh result ${index}`;
  const fields = record(value, where);
  return {
    number: count(fields, "number", where),
    title: text(fields, "title", where),
    author: text(record(fields.author, `${where}.author`), "login", where),
    body: text(fields, "body", where),
    draft: flag(fields, "isDraft", where),
    review: reviewState(fields.reviewDecision),
    mergeable: mergeableState(fields.mergeable),
    additions: count(fields, "additions", where),
    deletions: count(fields, "deletions", where),
    labels: list(fields.labels, `${where}.labels`).map((label) =>
      text(record(label, `${where}.labels`), "name", where),
    ),
    files: list(fields.files, `${where}.files`).map((file) =>
      changedFile(file, `${where}.files`),
    ),
    branch: text(fields, "headRefName", where),
    fork: flag(fields, "isCrossRepository", where),
    createdAt: text(fields, "createdAt", where),
    updatedAt: text(fields, "updatedAt", where),
    checks: countChecks(fields.statusCheckRollup, where),
  };
}

export async function loadLiveQueue(
  name: string,
  takenAt: string,
  gh: GhRunner = ghCli,
): Promise<LoadedQueue> {
  const repo = repository(name);
  const newest = (limit: number) =>
    gh([
      "pr",
      "list",
      "--repo",
      repo,
      "--state",
      "open",
      "--limit",
      String(limit),
      "--json",
      liveFields.join(","),
    ]);
  let limit = 100;
  let printed: string;
  try {
    printed = await newest(limit);
  } catch (error) {
    // GitHub gives up on 100 at once when they have many files and checks.
    if (!/HTTP 50[24]/.test(String(error))) throw error;
    limit = 50;
    printed = await newest(limit);
  }
  let value: unknown;
  try {
    value = JSON.parse(printed);
  } catch (cause) {
    throw new QueueError("gh did not print JSON", { cause });
  }
  const pullRequests = list(value, "gh result").map(livePullRequest);
  const fetched = new Map<number, Promise<string>>();
  return {
    queue: {
      repo,
      takenAt,
      pullRequests,
      ...(pullRequests.length === limit ? { partial: true } : {}),
    },
    diffs: (number) => {
      const known = fetched.get(number);
      if (known) return known;
      const diff = gh(["pr", "diff", String(number), "--repo", repo]);
      fetched.set(number, diff);
      return diff;
    },
  };
}

export function findPullRequest(queue: Queue, number: number): PullRequest {
  const found = queue.pullRequests.find((item) => item.number === number);
  if (!found) throw new QueueError(`#${number} is not in the ${queue.repo} queue`);
  return found;
}

/** Agent run logs change in every bot PR, so sharing one means nothing. */
const isNoise = (path: string) => path.startsWith("scripts/agents/logs/");

export function sharedFiles(left: PullRequest, right: PullRequest): string[] {
  const paths = new Set(right.files.map(({ path }) => path));
  return left.files
    .map(({ path }) => path)
    .filter((path) => paths.has(path) && !isNoise(path));
}
