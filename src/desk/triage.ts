import {
  createCustomParser,
  createLlmExecutor,
  createParser,
  defineSchema,
  isLlmExeError,
} from "llm-exe";
import type { Desk } from "./desk.ts";
import { UnusableReplyError } from "./errors.ts";
import { stepEvent } from "./ledger.ts";
import type { StepHook, StepListener } from "./ledger.ts";
import {
  assessmentPrompt,
  breakingPrompt,
  factsPrompt,
  kindPrompt,
  readFirstPrompt,
  releaseNotePrompt,
  reproPrompt,
  riskPrompt,
  testsPrompt,
} from "./prompts.ts";
import { defaultRepo } from "./project.ts";
import type { PullRequest, Queue } from "./queue.ts";

export const kinds = [
  "bugfix",
  "feature",
  "docs",
  "ci",
  "dependencies",
  "refactor",
] as const;
export type Kind = (typeof kinds)[number];

export const assessmentSchema = defineSchema({
  type: "object",
  properties: {
    summary: {
      type: "string",
      description: "What the change does, in one sentence",
    },
    area: {
      type: "string",
      enum: [
        "prompt",
        "llm",
        "parser",
        "executor",
        "state",
        "callable",
        "embedding",
        "errors",
        "docs",
        "tooling",
      ],
    },
    behaviorChange: {
      type: "boolean",
      description: "true if published code behaves differently after the merge",
    },
    reasons: {
      type: "array",
      description: "One to three short reasons for this assessment",
      items: { type: "string" },
      minItems: 1,
      maxItems: 3,
    },
  },
  required: ["summary", "area", "behaviorChange", "reasons"],
});

/** Other projects aren't split into llm-exe's modules. */
const anyProjectSchema = defineSchema({
  ...assessmentSchema,
  properties: {
    ...assessmentSchema.properties,
    area: {
      type: "string",
      description: "The part of the project it changes, in one to three words",
    },
  },
});

const assessmentSchemaFor = ({ repo }: Queue) =>
  repo === defaultRepo ? assessmentSchema : anyProjectSchema;

const releaseNoteSchema = defineSchema({
  type: "object",
  properties: {
    semver: { type: "string", enum: ["patch", "minor", "major"] },
    needsDocs: { type: "string", enum: ["yes", "no"] },
    releaseNote: { type: "string", minLength: 1 },
  },
  required: ["semver", "needsDocs", "releaseNote"],
});

const listedFiles = (input: unknown): string[] => {
  if (typeof input !== "object" || input === null || !("files" in input)) {
    return [];
  }
  return Array.isArray(input.files)
    ? input.files.flatMap((file: unknown) =>
        typeof file === "object" &&
        file !== null &&
        "path" in file &&
        typeof file.path === "string"
          ? [file.path]
          : [],
      )
    : [];
};

/** Keeps only paths the pull request really changes. Models invent files. */
const changedPathsParser = createCustomParser(
  "changedPaths",
  (reply: string, context): string[] => {
    const real = listedFiles(context.execution.input);
    const named = reply.split("\n").flatMap((line) => {
      const match = real
        .filter((path) => line.includes(path))
        .sort((a, b) => b.length - a.length)[0];
      return match ? [match] : [];
    });
    if (named.length === 0) {
      throw new UnusableReplyError("The model named no file from this change");
    }
    return [...new Set(named)];
  },
);

/** The part of an executor that listeners need, whatever it takes or returns. */
type Step = {
  name: string;
  on(event: "onSuccess" | "onError", hook: StepHook): unknown;
  off(event: "onSuccess" | "onError", hook: StepHook): unknown;
  once(event: "onSuccess" | "onError", hook: StepHook): unknown;
  getHookCount(): number | Record<string, number>;
};

const snippetParser = createParser("markdownCodeBlocks");

/** Code the author already put in the description. Costs nothing to read. */
export function snippetsInDescription(pullRequest: PullRequest) {
  try {
    return snippetParser
      .parse(pullRequest.body)
      .filter(({ language }) => /^(ts|js|tsx|jsx|typescript|javascript)$/.test(language));
  } catch (error) {
    // Descriptions are cut at 5000 characters, which can leave a fence open.
    if (isLlmExeError(error, "parser.parse_failed")) return [];
    throw error;
  }
}

/**
 * Builds the executors once. They are shared by every pull request in the run,
 * so each call is tagged with its own trace id.
 */
export function createReviewer({ queue, model, ledger, diffs }: Desk) {
  const loaded = { queue, diffs };
  const llm = ledger.meter(model);
  const options = { hooks: ledger.hooks(model) };

  const schema = assessmentSchemaFor(queue);
  const assessment = createLlmExecutor(
    {
      name: "assessment",
      llm,
      prompt: assessmentPrompt(loaded),
      parser: createParser("json", { schema }),
    },
    options,
  );
  const breaking = createLlmExecutor(
    {
      name: "breaking",
      llm,
      prompt: breakingPrompt(loaded),
      parser: createParser("boolean", { match: "extract" }),
    },
    options,
  );
  const risk = createLlmExecutor(
    {
      name: "risk",
      llm,
      prompt: riskPrompt(loaded),
      parser: createParser("number"),
    },
    options,
  );
  const kind = createLlmExecutor(
    {
      name: "kind",
      llm,
      prompt: kindPrompt(loaded, kinds),
      parser: createParser("stringExtract", { enum: kinds }),
    },
    options,
  );
  const tests = createLlmExecutor(
    {
      name: "tests",
      llm,
      prompt: testsPrompt(loaded),
      parser: createParser("listToArray"),
    },
    options,
  );
  const facts = createLlmExecutor(
    {
      name: "facts",
      llm,
      prompt: factsPrompt(loaded),
      parser: createParser("listToKeyValue"),
    },
    options,
  );
  const releaseNote = createLlmExecutor(
    {
      name: "release-note",
      llm,
      prompt: releaseNotePrompt(loaded),
      parser: createParser("listToJson", { schema: releaseNoteSchema }),
    },
    options,
  );
  const readFirst = createLlmExecutor(
    {
      name: "read-first",
      llm,
      prompt: readFirstPrompt(loaded),
      parser: changedPathsParser,
    },
    options,
  );
  const repro = createLlmExecutor(
    {
      name: "repro",
      llm,
      prompt: reproPrompt(loaded),
      parser: createParser("markdownCodeBlock"),
    },
    options,
  );

  const quickSteps: Step[] = [assessment, breaking, risk, kind];
  const deepSteps: Step[] = [tests, facts, releaseNote, readFirst, repro];
  const steps = [...quickSteps, ...deepSteps];

  /** The four answers the merge order needs. */
  async function triage(pullRequest: PullRequest, focus?: string) {
    const trace = { traceId: ledger.traceFor(pullRequest.number) };
    const input = { ...pullRequest, ...(focus ? { focus } : {}) };
    const [assessed, breaks, riskScore, kindOfChange] = await Promise.all([
      assessment.execute({ ...input, schema }, trace),
      breaking.execute(input, trace),
      risk.execute(input, trace),
      kind.execute(input, trace),
    ]);
    if (riskScore < 0 || riskScore > 10) {
      throw new UnusableReplyError(
        `The model scored the risk ${riskScore}, which is not between 0 and 10`,
      );
    }
    return {
      number: pullRequest.number,
      updatedAt: pullRequest.updatedAt,
      ...assessed,
      breaking: breaks,
      risk: riskScore,
      kind: kindOfChange,
    };
  }

  /** Everything a person needs in front of them to review it by hand. */
  async function prepare(pullRequest: PullRequest, focus?: string) {
    const trace = { traceId: ledger.traceFor(pullRequest.number) };
    const input = { ...pullRequest, ...(focus ? { focus } : {}) };
    const snippets = snippetsInDescription(pullRequest);
    const [checkByHand, reviewerFacts, release, files, script] =
      await Promise.all([
        tests.execute(input, trace),
        facts.execute(input, trace),
        releaseNote.execute(input, trace),
        readFirst.execute(input, trace),
        snippets[0] ?? repro.execute(input, trace),
      ]);
    return {
      checkByHand,
      facts: reviewerFacts,
      release,
      readFirst: files,
      repro: { ...script, from: snippets[0] ? "author" : "model" },
    };
  }

  /**
   * Reports progress for one pull request. The executors outlive the request,
   * so the listeners come off again when it is done.
   */
  async function withProgress<Value>(
    pullRequest: PullRequest,
    listener: StepListener,
    work: () => Promise<Value>,
  ): Promise<Value> {
    const traceId = ledger.traceFor(pullRequest.number);
    const done: StepHook = (_execution, executor) => {
      if (executor.traceId === traceId) {
        listener(stepEvent(executor, "done", null));
      }
    };
    const failed: StepHook = (execution, executor) => {
      if (executor.traceId === traceId) {
        listener(stepEvent(executor, "failed", execution.errorCode ?? null));
      }
    };
    for (const step of steps) {
      step.on("onSuccess", done);
      step.on("onError", failed);
    }
    try {
      return await work();
    } finally {
      for (const step of steps) {
        step.off("onSuccess", done);
        step.off("onError", failed);
      }
    }
  }

  /**
   * Triages several pull requests, one at a time to stay under rate limits.
   * One that fails doesn't stop the rest. `onTrouble` hears about each failing
   * step once, not once per pull request.
   */
  async function triageAll(
    pullRequests: PullRequest[],
    onTrouble: StepListener = () => {},
  ) {
    const warn: StepHook = (execution, executor) => {
      onTrouble(stepEvent(executor, "failed", execution.errorCode ?? null));
    };
    for (const step of quickSteps) step.once("onError", warn);
    const reviews: Triage[] = [];
    const failures: { number: number; error: unknown }[] = [];
    try {
      for (const pullRequest of pullRequests) {
        try {
          reviews.push(await triage(pullRequest));
        } catch (error) {
          failures.push({ number: pullRequest.number, error });
        }
      }
    } finally {
      for (const step of quickSteps) step.off("onError", warn);
    }
    return { reviews, failures };
  }

  /** Listeners per step. A leak would show up here as a growing number. */
  const listenerCounts = () =>
    Object.fromEntries(steps.map((step) => [step.name, step.getHookCount()]));

  return { triage, prepare, triageAll, withProgress, listenerCounts };
}

export type Reviewer = ReturnType<typeof createReviewer>;
export type Triage = Awaited<ReturnType<Reviewer["triage"]>>;
export type Preparation = Awaited<ReturnType<Reviewer["prepare"]>>;
