import { createLlmExecutor, createParser, defineSchema } from "llm-exe";
import { settle } from "./desk.ts";
import type { Desk } from "./desk.ts";
import { explainFailure } from "./failures.ts";
import type { Failure } from "./failures.ts";
import type { DeskModel, Provider } from "./models.ts";
import { panelPrompt } from "./prompts.ts";
import type { PullRequest } from "./queue.ts";

const voteSchema = defineSchema({
  type: "object",
  properties: {
    verdict: {
      type: "string",
      enum: ["merge", "hold"],
      description: "merge or hold",
    },
    reason: { type: "string", description: "one short sentence" },
  },
  required: ["verdict", "reason"],
});

export type Vote = {
  provider: Provider;
  model: string;
  verdict: "merge" | "hold";
  reason: string;
};
export type Absence = { provider: Provider; model: string; failure: Failure };

export type PanelResult = {
  votes: Vote[];
  absent: Absence[];
  /** Null when nobody voted. A tie counts as hold. */
  outcome: { verdict: "merge" | "hold"; agreement: number } | null;
};

/** Asks every model the same question at once. A provider that is down is
 * reported as absent and never costs the others their vote. */
export async function askPanel(
  { queue, diffs, ledger }: Pick<Desk, "queue" | "diffs" | "ledger">,
  members: DeskModel[],
  pullRequest: PullRequest,
): Promise<PanelResult> {
  const results = await Promise.all(
    members.map(async (member) => ({
      member,
      vote: await settle(
        createLlmExecutor(
          {
            name: `panel-${member.provider}`,
            llm: ledger.meter(member),
            prompt: panelPrompt({ queue, diffs }),
            // Some models wrap JSON in prose or a fence even when told not to.
            parser: createParser("json", { schema: voteSchema, match: "extract" }),
          },
          { hooks: ledger.hooks(member) },
        ).execute(
          { ...pullRequest, schema: voteSchema },
          { traceId: ledger.traceFor(pullRequest.number) },
        ),
      ),
    })),
  );
  const votes: Vote[] = [];
  const absent: Absence[] = [];
  for (const { member, vote } of results) {
    const { provider, model } = member;
    if (vote.ok) votes.push({ provider, model, ...vote.value });
    else absent.push({ provider, model, failure: explainFailure(vote.error) });
  }
  if (votes.length === 0) return { votes, absent, outcome: null };
  const merges = votes.filter(({ verdict }) => verdict === "merge").length;
  const majority = merges > votes.length / 2 ? "merge" : "hold";
  const agreeing = votes.filter(({ verdict }) => verdict === majority).length;
  return {
    votes,
    absent,
    outcome: {
      verdict: majority,
      agreement: Math.round((agreeing / votes.length) * 100) / 100,
    },
  };
}
