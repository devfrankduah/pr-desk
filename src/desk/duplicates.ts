import {
  createEmbedding,
  createLlmExecutor,
  createParser,
  defineSchema,
} from "llm-exe";
import type { Desk } from "./desk.ts";
import { UnusableReplyError } from "./errors.ts";
import { embeddingModel } from "./models.ts";
import { duplicatePrompt } from "./prompts.ts";
import { findPullRequest, sharedFiles } from "./queue.ts";
import type { PullRequest } from "./queue.ts";

export type Pair = {
  left: number;
  right: number;
  similarity: number;
  shared: string[];
};

export type Duplicate = Pair & { keep: number; why: string };

const duplicateSchema = defineSchema({
  type: "object",
  properties: {
    sameJob: {
      type: "boolean",
      description: "true if merging both would be pointless",
    },
    keep: {
      type: "integer",
      description: "the number of the more complete one, without #",
    },
    why: { type: "string", description: "one short sentence" },
  },
  required: ["sameJob", "keep", "why"],
});

/** Close enough in meaning on its own. */
const similarEnough = 0.75;
/** Enough when the two also change the same files. */
const similarWithSharedFiles = 0.5;

export function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length !== right.length || left.length === 0) {
    throw new RangeError("Vectors must have the same length and not be empty");
  }
  let dot = 0;
  let leftSize = 0;
  let rightSize = 0;
  left.forEach((value, index) => {
    const other = right[index] ?? 0;
    dot += value * other;
    leftSize += value * value;
    rightSize += other * other;
  });
  const size = Math.sqrt(leftSize) * Math.sqrt(rightSize);
  return size === 0 ? 0 : dot / size;
}

const embeddingText = ({ title, body, files }: PullRequest) =>
  [title, files.map(({ path }) => path).join("\n"), body.slice(0, 600)].join(
    "\n\n",
  );

/** One request for the whole queue, one vector per pull request, in order. */
export async function embedQueue(
  { ledger }: Pick<Desk, "ledger">,
  pullRequests: PullRequest[],
  request: { maxDelay?: number } = {},
): Promise<number[][]> {
  const { model, dimensions, price } = embeddingModel;
  const embeddings = createEmbedding("openai.embedding.v1", {
    model,
    dimensions,
    ...request,
  });
  const texts = pullRequests.map(embeddingText);
  const reply = await ledger.spend(
    price,
    { input: texts.join("").length, output: 0 },
    () => embeddings.call(texts),
    (result) => result.getResult().usage,
  );
  const vectors = pullRequests.map((_, index) => reply.getEmbedding(index));
  if (vectors.some((vector) => vector?.length !== dimensions)) {
    throw new UnusableReplyError(
      `Expected ${texts.length} vectors with ${dimensions} numbers each`,
    );
  }
  return vectors;
}

/** Pairs worth asking about, most similar first. */
export function likelyPairs(
  pullRequests: PullRequest[],
  vectors: number[][],
): Pair[] {
  const pairs: Pair[] = [];
  pullRequests.forEach((left, leftIndex) => {
    pullRequests.slice(leftIndex + 1).forEach((right, offset) => {
      const similarity = cosineSimilarity(
        vectors[leftIndex] ?? [],
        vectors[leftIndex + 1 + offset] ?? [],
      );
      const shared = sharedFiles(left, right);
      const needed =
        shared.length > 0 ? similarWithSharedFiles : similarEnough;
      if (similarity >= needed) {
        pairs.push({
          left: left.number,
          right: right.number,
          similarity: Math.round(similarity * 1000) / 1000,
          shared,
        });
      }
    });
  });
  return pairs.sort((a, b) => b.similarity - a.similarity || a.left - b.left);
}

/** Embeddings find pull requests about the same thing. The model decides
 * whether they also do the same job. */
export async function findDuplicates(
  desk: Desk,
  options: { maxPairs?: number; maxDelay?: number } = {},
): Promise<{ duplicates: Duplicate[]; checked: Pair[]; skipped: number }> {
  const { queue, model, ledger } = desk;
  const { maxPairs = 6, ...request } = options;
  if (queue.pullRequests.length < 2) {
    return { duplicates: [], checked: [], skipped: 0 };
  }
  const vectors = await embedQueue(desk, queue.pullRequests, request);
  const pairs = likelyPairs(queue.pullRequests, vectors);
  const checked = pairs.slice(0, maxPairs);
  const confirm = createLlmExecutor(
    {
      name: "confirm-duplicate",
      llm: ledger.meter(model),
      prompt: duplicatePrompt(),
      parser: createParser("json", { schema: duplicateSchema }),
    },
    { hooks: ledger.hooks(model) },
  );
  const duplicates: Duplicate[] = [];
  for (const pair of checked) {
    const answer = await confirm.execute(
      {
        left: findPullRequest(queue, pair.left),
        right: findPullRequest(queue, pair.right),
        shared: pair.shared,
        schema: duplicateSchema,
      },
      { traceId: ledger.traceFor(`${pair.left}-${pair.right}`) },
    );
    if (!answer.sameJob) continue;
    if (answer.keep !== pair.left && answer.keep !== pair.right) {
      throw new UnusableReplyError(
        `Asked to choose between #${pair.left} and #${pair.right}, the model said #${answer.keep}`,
      );
    }
    duplicates.push({ ...pair, keep: answer.keep, why: answer.why });
  }
  return { duplicates, checked, skipped: pairs.length - checked.length };
}
