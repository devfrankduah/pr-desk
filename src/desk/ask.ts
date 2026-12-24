import {
  createCallableExecutor,
  createDialogue,
  createLlmFunctionExecutor,
  guards,
  useExecutors,
} from "llm-exe";
import type { IChatMessages, OutputResultsFunction } from "llm-exe";
import type { Desk } from "./desk.ts";
import { UnusableReplyError } from "./errors.ts";
import { askPrompt, lastWordPrompt } from "./prompts.ts";
import type { AskInput } from "./prompts.ts";
import { findPullRequest, sharedFiles } from "./queue.ts";
import type { PullRequest } from "./queue.ts";

/** Arguments a model may send. Checked by each tool before it runs. */
type ToolInput = { number?: number; path?: string; text?: string };

const maxDiffCharacters = 4000;

export type Limits = { turns: number; diffs: number };
const defaultLimits: Limits = { turns: 5, diffs: 3 };

export type Lookup = { tool: string; asked: string; found: string; ok: boolean };

export type Answer = {
  text: string;
  /** Pull requests the tools returned while answering. */
  sources: number[];
  lookups: Lookup[];
  /** False when the lookup limit was reached and the answer may be partial. */
  complete: boolean;
};

const numberParameter = {
  type: "integer",
  description: "The pull request number, without #",
};

const headline = ({ number, title, review, draft, checks }: PullRequest) =>
  `#${number} ${title} | review: ${review}${draft ? " | draft" : ""} | CI: ${checks.passed} passed, ${checks.failed} failed`;

/** Read-only tools. Nothing here can write to GitHub or to disk. */
export function createQueueTools({ queue, diffs }: Pick<Desk, "queue" | "diffs">) {
  const known = (input: ToolInput) => {
    const { number } = input;
    if (typeof number !== "number" || !Number.isInteger(number)) {
      return {
        result: false,
        attributes: { error: `"number" must be a pull request number` },
      };
    }
    return queue.pullRequests.some((item) => item.number === number)
      ? { result: true, attributes: {} }
      : {
          result: false,
          attributes: { error: `#${number} is not in the open queue` },
        };
  };
  const chosen = ({ number }: ToolInput) => findPullRequest(queue, number ?? NaN);

  // Handlers return text for the model plus attributes for the app. llm-exe
  // splits the two, so the declared result type is left as unknown.
  const listParameters = {
    type: "object",
    properties: {
      text: {
        type: "string",
        description: "Only list pull requests whose title or files contain this",
      },
    },
    required: [],
  };
  const list = createCallableExecutor<ToolInput, unknown>({
    name: "list_pull_requests",
    description: "List open pull requests with their review and CI state",
    input: JSON.stringify(listParameters),
    parameters: listParameters,
    handler: ({ text }) => {
      const wanted = (text ?? "").toLowerCase();
      const found = queue.pullRequests.filter(({ title, files }) =>
        [title, ...files.map(({ path }) => path)].some((value) =>
          value.toLowerCase().includes(wanted),
        ),
      );
      return {
        result: found.map(headline).join("\n") || "No pull request matches",
        attributes: { sources: found.map(({ number }) => number) },
      };
    },
    validateInput: ({ text }) =>
      text === undefined || typeof text === "string"
        ? { result: true, attributes: {} }
        : { result: false, attributes: { error: `"text" must be text` } },
  });

  const oneParameters = {
    type: "object",
    properties: { number: numberParameter },
    required: ["number"],
  };
  const get = createCallableExecutor<ToolInput, unknown>({
    name: "get_pull_request",
    description: "Read one pull request: state, changed files and description",
    input: JSON.stringify(oneParameters),
    parameters: oneParameters,
    validateInput: known,
    handler: (input) => {
      const found = chosen(input);
      return {
        result: `${headline(found)}
Files: ${found.files.map(({ path }) => path).join(", ")}
Description: ${found.body.slice(0, 1000)}`,
        attributes: { sources: [found.number] },
      };
    },
  });

  const overlap = createCallableExecutor<ToolInput, unknown>({
    name: "find_overlaps",
    description:
      "List other open pull requests that change the same files as this one",
    input: JSON.stringify(oneParameters),
    parameters: oneParameters,
    validateInput: known,
    visibilityHandler: () => queue.pullRequests.length > 1,
    handler: (input) => {
      const found = chosen(input);
      const overlaps = queue.pullRequests
        .filter((other) => other.number !== found.number)
        .map((other) => ({ other, shared: sharedFiles(found, other) }))
        .filter(({ shared }) => shared.length > 0);
      return {
        result:
          overlaps
            .map(({ other, shared }) => `${headline(other)} | shares: ${shared.join(", ")}`)
            .join("\n") || `Nothing else changes the files in #${found.number}`,
        attributes: {
          sources: [found.number, ...overlaps.map(({ other }) => other.number)],
        },
      };
    },
  });

  const diffParameters = {
    type: "object",
    properties: {
      number: numberParameter,
      path: { type: "string", description: "Only this file's part of the diff" },
    },
    required: ["number"],
  };
  const readDiff = createCallableExecutor<ToolInput, unknown>({
    name: "read_diff",
    description: "Read the code a pull request changes. Large, so use it last",
    input: JSON.stringify(diffParameters),
    parameters: diffParameters,
    validateInput: known,
    // Diffs are the expensive lookup. Once the allowance is used up the model
    // is no longer offered the tool.
    visibilityHandler: (_input, _context, attributes) =>
      typeof attributes?.diffsLeft === "number" && attributes.diffsLeft > 0,
    handler: async (input) => {
      const found = chosen(input);
      const diff = await diffs(found.number);
      const part = input.path
        ? diff
            .split(/^(?=diff --git )/m)
            .find((section) => section.startsWith(`diff --git a/${input.path} `))
        : diff;
      return {
        result: (part ?? `#${found.number} has no diff for ${input.path}`).slice(
          0,
          maxDiffCharacters,
        ),
        attributes: { sources: [found.number], diffRead: true },
      };
    },
  });

  return useExecutors<ToolInput, unknown>([list, get, overlap, readDiff]);
}

export type QueueTools = ReturnType<typeof createQueueTools>;

const readSources = (attributes: unknown): number[] =>
  typeof attributes === "object" &&
  attributes !== null &&
  "sources" in attributes &&
  Array.isArray(attributes.sources)
    ? attributes.sources.filter((source) => typeof source === "number")
    : [];

const readError = (attributes: unknown): string =>
  typeof attributes === "object" &&
  attributes !== null &&
  "error" in attributes &&
  typeof attributes.error === "string"
    ? attributes.error
    : "the arguments were rejected";

/** Runs one tool call. Mistakes go back to the model as text it can act on. */
async function runTool(
  tools: QueueTools,
  offered: string[],
  call: OutputResultsFunction,
): Promise<Lookup & { sources: number[] }> {
  const asked = JSON.stringify(call.input);
  const refuse = (found: string) => ({
    tool: call.name,
    asked,
    found,
    ok: false,
    sources: [],
  });
  const tool = tools.getFunction(call.name);
  if (!tool || !offered.includes(call.name)) {
    return refuse(
      `There is no tool called ${call.name} here. Use one of: ${offered.join(", ")}`,
    );
  }
  const check = await tool.validateInput(call.input);
  if (!check.result) {
    return refuse(`Not run: ${readError(check.attributes)}`);
  }
  try {
    const { result, attributes } = await tool.execute(call.input);
    return {
      tool: call.name,
      asked,
      found: typeof result === "string" ? result : JSON.stringify(result),
      ok: true,
      sources: readSources(attributes),
    };
  } catch (error) {
    return refuse(
      `The lookup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function ask(
  { queue, diffs, model, ledger }: Desk,
  question: string,
  options: { earlier?: IChatMessages; limits?: Partial<Limits> } = {},
): Promise<Answer> {
  const { earlier = [] } = options;
  const limits = { ...defaultLimits, ...options.limits };
  const tools = createQueueTools({ queue, diffs });
  const llm = ledger.meter(model);
  const trace = { traceId: ledger.traceFor("ask") };
  const agent = createLlmFunctionExecutor(
    { name: "ask", llm, prompt: (input: AskInput) => askPrompt(input) },
    { hooks: ledger.hooks(model) },
  );

  const working = createDialogue("lookups");
  const lookups: Lookup[] = [];
  const sources = new Set<number>();
  const finish = (text: string, complete: boolean): Answer => {
    if (text.trim() === "") {
      throw new UnusableReplyError("The model returned no answer");
    }
    return {
      text: text.trim(),
      sources: [...sources].sort((a, b) => a - b),
      lookups,
      complete,
    };
  };

  for (let turn = 0; turn < limits.turns; turn += 1) {
    const diffsRead = lookups.filter(
      ({ tool, ok }) => ok && tool === "read_diff",
    ).length;
    const offered = tools.getVisibleFunctions(
      { text: question },
      { diffsLeft: limits.diffs - diffsRead },
    );
    const reply = await agent.execute(
      { repo: queue.repo, question, earlier, lookups: working.getHistory() },
      {
        ...trace,
        functionCall: "auto",
        functions: offered.map(({ name, description, parameters }) => ({
          name,
          description,
          parameters,
        })),
      },
    );
    if (typeof reply === "string") return finish(reply, true);
    if (!guards.hasFunctionCall(reply)) {
      throw new UnusableReplyError("The model returned no answer");
    }
    const names = offered.map(({ name }) => name);
    for (const part of reply) {
      if (guards.isOutputResultContentText(part)) {
        working.setAssistantMessage(part);
      } else if (guards.isFunctionCall(part)) {
        const { sources: found, ...lookup } = await runTool(tools, names, part);
        // Each result directly follows its call. OpenAI rejects a call that is
        // followed by anything other than its own result.
        working
          .setToolCallMessage({
            name: part.name,
            arguments: lookup.asked,
            id: part.functionId,
          })
          .setToolMessage(lookup.found || "(empty)", part.name, part.functionId);
        lookups.push(lookup);
        for (const source of found) sources.add(source);
      }
    }
  }

  const prompt = await lastWordPrompt().formatAsync({
    repo: queue.repo,
    question,
    findings: lookups,
  });
  return finish((await llm.call(prompt)).getResultText(), false);
}
