import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createLlmExecutor,
  createState,
  createStateFrom,
  createStateItem,
  guards,
} from "llm-exe";
import type { IChatMessages } from "llm-exe";
import type { Desk } from "./desk.ts";
import type { Duplicate } from "./duplicates.ts";
import { SessionError } from "./errors.ts";
import type { PlanStep } from "./plan.ts";
import { defaultRepo } from "./project.ts";
import { recapPrompt } from "./prompts.ts";
import type { Queue } from "./queue.ts";
import type { Preparation, Triage } from "./triage.ts";

export const defaultDataFolder = fileURLToPath(
  new URL("../../data", import.meta.url),
);

export type SavedFiles = { session: string; queue: string };

/** Each repository has its own files, so work on one never replaces another's. */
export function filesFor(repo: string, folder = defaultDataFolder): SavedFiles {
  // No repository name has an @ in it, so no two can share a file.
  const suffix = repo === defaultRepo ? "" : `-${repo.replace("/", "@")}`;
  return {
    session: join(folder, `session${suffix}.json`),
    queue: join(folder, `queue${suffix}.json`),
  };
}

export type SavedPlan = { steps: PlanStep[]; explanation: string };

/** Everything PR desk remembers between runs. Rewritten as a whole. */
export type Work = {
  reviews: Triage[];
  preparations: (Preparation & { number: number; updatedAt: string })[];
  duplicates: Duplicate[] | null;
  plan: SavedPlan | null;
  message: string | null;
};

export type Session = {
  state: ReturnType<typeof createState>;
  /** True when the queue changed since the saved work was done. */
  stale: boolean;
};

const conversation = "conversation";
const workItem = "work";
const emptyWork = (): Work => ({
  reviews: [],
  preparations: [],
  duplicates: null,
  plan: null,
  message: null,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks the outer shape only. The file is written by this module alone. */
function isWork(value: unknown): value is Work {
  return (
    isRecord(value) &&
    Array.isArray(value.reviews) &&
    Array.isArray(value.preparations) &&
    (value.duplicates === null || Array.isArray(value.duplicates)) &&
    (value.plan === null || isRecord(value.plan)) &&
    (value.message === null || typeof value.message === "string")
  );
}

export function newSession(queue: Queue): Session {
  const state = createState();
  state.createDialogue(conversation);
  state.createContextItem(createStateItem(workItem, emptyWork()));
  state.setAttribute("repo", queue.repo);
  state.setAttribute("queueTakenAt", queue.takenAt);
  return { state, stale: false };
}

export async function loadSession(
  queue: Queue,
  file: string,
): Promise<Session> {
  let saved: unknown;
  try {
    saved = JSON.parse(await readFile(file, "utf8"));
  } catch (cause) {
    if (isRecord(cause) && cause.code === "ENOENT") return newSession(queue);
    throw new SessionError(`Could not read the saved session in ${file}`, {
      cause,
    });
  }
  const state = createStateFrom(saved);
  if (!isWork(state.getContextValue<unknown>(workItem))) {
    throw new SessionError(`The saved session in ${file} is damaged`);
  }
  state.useDialogue(conversation);
  if (state.attributes.repo !== queue.repo) return newSession(queue);
  return { state, stale: state.attributes.queueTakenAt !== queue.takenAt };
}

/** Writes beside the file and renames, so a crash can't leave half a file. */
async function writeWhole(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const draft = `${file}.${randomUUID()}`;
  await writeFile(draft, `${JSON.stringify(value, null, 2)}\n`);
  await rename(draft, file);
}

export const saveSession = ({ state }: Session, file: string): Promise<void> =>
  writeWhole(file, state.serialize());

/** The queue the saved work is about. --offline reads it back. */
export const saveQueue = (queue: Queue, file: string): Promise<void> =>
  writeWhole(file, queue);

export function readWork({ state }: Session): Work {
  const work = state.getContextValue<unknown>(workItem);
  if (!isWork(work)) throw new SessionError("The session has lost its work");
  return work;
}

export function updateWork(session: Session, change: Partial<Work>): void {
  session.state
    .getContext<Work>(workItem)
    .setValue({ ...readWork(session), ...change });
}

/** Adds or replaces by pull request number, so a second review wins. */
export const mergeByNumber = <Item extends { number: number }>(
  existing: Item[],
  added: Item[],
): Item[] => {
  const byNumber = new Map(existing.map((item) => [item.number, item]));
  for (const item of added) byNumber.set(item.number, item);
  return [...byNumber.values()].sort((a, b) => b.number - a.number);
};

/**
 * Keeps saved answers for pull requests that have not changed since, and drops
 * everything that depended on the old queue.
 */
export function refreshSession(session: Session, queue: Queue): void {
  const updatedAt = new Map(
    queue.pullRequests.map((item) => [item.number, item.updatedAt]),
  );
  const current = <Item extends { number: number; updatedAt: string }>(
    items: Item[],
  ) => items.filter((item) => updatedAt.get(item.number) === item.updatedAt);
  const work = readWork(session);
  updateWork(session, {
    ...emptyWork(),
    reviews: current(work.reviews),
    preparations: current(work.preparations),
  });
  session.state.getDialogue(conversation).resetValue();
  session.state.deleteAttribute("recap");
  session.state.setAttribute("queueTakenAt", queue.takenAt);
  session.stale = false;
}

export function rememberAnswer(
  session: Session,
  question: string,
  answer: string,
): void {
  session.state.getDialogue(conversation).setMessageTurn(question, answer);
  // It described the conversation without this turn.
  session.state.deleteAttribute("recap");
}

export const forgetConversation = (session: Session): void => {
  session.state.getDialogue(conversation).resetValue();
  session.state.deleteAttribute("recap");
};

export const conversationSoFar = ({ state }: Session): IChatMessages =>
  state.getDialogue(conversation).getHistory();

/** The last answer saved for exactly this question. */
export function savedAnswer(session: Session, question: string): string | null {
  const history = conversationSoFar(session);
  const wanted = question.trim().toLowerCase();
  for (let index = history.length - 2; index >= 0; index -= 1) {
    const asked = history[index];
    const answered = history[index + 1];
    if (
      asked &&
      answered &&
      guards.isUserMessage(asked) &&
      guards.isAssistantMessage(answered) &&
      typeof asked.content === "string" &&
      asked.content.trim().toLowerCase() === wanted
    ) {
      return answered.content;
    }
  }
  return null;
}

/** One paragraph on what was asked so far, saved until the next question. */
export async function recap(
  { model, ledger }: Pick<Desk, "model" | "ledger">,
  session: Session,
): Promise<string | null> {
  const saved: unknown = session.state.attributes.recap;
  if (typeof saved === "string") return saved;
  const history = conversationSoFar(session);
  if (history.length === 0) return null;
  const summary = await createLlmExecutor(
    { name: "recap", llm: ledger.meter(model), prompt: recapPrompt() },
    { hooks: ledger.hooks(model) },
  ).execute({ history }, { traceId: ledger.traceFor("recap") });
  session.state.setAttribute("recap", summary.trim());
  return summary.trim();
}
