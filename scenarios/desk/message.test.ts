import assert from "node:assert/strict";
import { test } from "node:test";
import { scripted } from "../../testing/wire.ts";
import { fillTemplate, isUsableTemplate, writeMessage } from "../../src/desk/message.ts";
import type { PlanStep } from "../../src/desk/plan.ts";
import { deskFor, field, onWire, pullRequest, queueOf, says } from "./support.ts";

const step = (number: number, changes: Partial<PlanStep> = {}): PlanStep => ({
  position: number,
  number,
  title: `Change ${number}`,
  verdict: "merge",
  reasons: ["approved", "CI passed"],
  rebaseAfter: [],
  ...changes,
});
const steps = [
  step(1, { title: "Use `{{name}}` & <b> \"quotes\" $& it's" }),
  step(2),
  step(3, { verdict: "hold", reasons: ["still a draft", "has conflicts"] }),
];
const lines = {
  ready: "#1 Use `{{name}}` & <b> \"quotes\" $& it's\n#2 Change 2",
  waiting: "#3 Change 3 (still a draft, has conflicts)",
};
const standard = `Quick update on the queue: 3 open pull requests.

Ready to merge, in this order:
${lines.ready}

Waiting on something:
${lines.waiting}`;

const draftWith = (draft: string) =>
  onWire(scripted([says(draft)]), async ({ calls }) => ({
    message: await writeMessage(deskFor(queueOf([pullRequest()])), steps, "Maya & co"),
    sent: calls[0],
  }));

test("fills the model's wording with facts from the plan", async () => {
  const { message, sent } = await draftWith(
    "Hey Maya, {{count}} are open.\n\nGood to go:\n{{ready}}\n\nNot yet:\n{{waiting}}\n",
  );
  assert.deepEqual(message, {
    text: `Hey Maya, 3 are open.\n\nGood to go:\n${lines.ready}\n\nNot yet:\n${lines.waiting}`,
    wording: "model",
  });
  assert.deepEqual(field(sent, "messages"), [
    {
      role: "system",
      content:
        "You draft short, friendly status messages between maintainers of an open source library.",
    },
    {
      role: "user",
      content: `Draft a message to Maya & co about the pull request queue. 2 are ready to merge and 1 is waiting on something.

Write these three placeholders exactly as shown, each once. They are replaced with real values afterwards, so don't invent any numbers or titles yourself:
- {{count}}: how many pull requests are open, used inside a sentence
- {{ready}}: the list of pull requests to merge, alone on its line
- {{waiting}}: the list of the others, alone on its line
Introduce each list with a few words of your own. Under 80 words, plain text.`,
    },
  ]);
});

for (const [name, draft] of [
  ["leaves a value out", "{{count}} are open:\n{{ready}}"],
  ["uses a value twice", "{{count}} {{count}} {{ready}} {{waiting}}"],
  ["invents a number", "{{count}} open, 12 closed. {{ready}} {{waiting}}"],
  ["names a pull request", "Start with #4! {{count}} {{ready}} {{waiting}}"],
  ["adds other template syntax", "{{count}} {{ready}} {{waiting}} {{#each files}}{{/each}}"],
  ["adds a loose brace", "{{count}} {{ready}} {{waiting}} }"],
  ["uses three braces", "{{{count}}} {{ready}} {{waiting}}"],
  ["says nothing", ""],
] as const) {
  test(`uses the standard wording when the draft ${name}`, async () => {
    assert.equal(isUsableTemplate(draft), false);
    const { message } = await draftWith(draft);
    assert.deepEqual(message, { text: standard, wording: "standard" });
  });
}

test("says so when a list is empty", () => {
  assert.equal(fillTemplate("{{count}}|{{ready}}|{{waiting}}", []), "0|nothing right now|nothing right now");
});
