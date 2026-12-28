import { createLlmExecutor, createParser } from "llm-exe";
import type { Desk } from "./desk.ts";
import type { PlanStep } from "./plan.ts";
import { messagePlaceholders, messagePrompt } from "./prompts.ts";

export type Message = {
  text: string;
  /** "standard" when the model's draft could not be used. */
  wording: "model" | "standard";
};

const standardTemplate = `Quick update on the queue: {{count}} open pull requests.

Ready to merge, in this order:
{{ready}}

Waiting on something:
{{waiting}}`;

const templateParser = createParser("replaceStringTemplate");

const describe = ({ number, title, reasons, verdict }: PlanStep) =>
  verdict === "merge"
    ? `#${number} ${title}`
    : `#${number} ${title} (${reasons.join(", ")})`;

const listOrNone = (steps: PlanStep[]) =>
  steps.map(describe).join("\n") || "nothing right now";

/**
 * A draft is only a template: every number and title comes from the plan. One
 * that drops a value, repeats one or adds other template syntax is refused.
 */
export function isUsableTemplate(draft: string): boolean {
  const everyValueOnce = messagePlaceholders.every(
    (name) => draft.split(`{{${name}}}`).length === 2,
  );
  const rest = messagePlaceholders.reduce(
    (text, name) => text.replace(`{{${name}}}`, ""),
    draft,
  );
  return everyValueOnce && !/[{}]|#?\d/.test(rest);
}

/** Fills the template. Titles are plain text, so they must not be escaped. */
export function fillTemplate(template: string, steps: PlanStep[]): string {
  const plain = template.replace(/\{\{(\w+)\}\}/g, "{{{$1}}}");
  return templateParser.parse(plain, {
    count: steps.length,
    ready: listOrNone(steps.filter(({ verdict }) => verdict === "merge")),
    waiting: listOrNone(steps.filter(({ verdict }) => verdict !== "merge")),
  });
}

export async function writeMessage(
  { queue, model, ledger }: Pick<Desk, "queue" | "model" | "ledger">,
  steps: PlanStep[],
  audience: string,
): Promise<Message> {
  const ready = steps.filter(({ verdict }) => verdict === "merge").length;
  const draft = await createLlmExecutor(
    {
      name: "draft-message",
      llm: ledger.meter(model),
      prompt: messagePrompt(queue),
      parser: createParser("string"),
    },
    { hooks: ledger.hooks(model) },
  ).execute(
    { audience, ready, waiting: steps.length - ready },
    { traceId: ledger.traceFor("message") },
  );
  const usable = isUsableTemplate(draft);
  return {
    text: fillTemplate(usable ? draft.trim() : standardTemplate, steps),
    wording: usable ? "model" : "standard",
  };
}
