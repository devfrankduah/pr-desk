import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { scripted } from "../../testing/wire.ts";
import type { Wire } from "../../testing/wire.ts";
import { main } from "../../src/cli.ts";
import {
  answering,
  errorReply,
  goodTriage,
  onWire,
  pullRequest,
  questions,
  says,
  smallDiff,
  times,
} from "./support.ts";

const folder = await mkdtemp(join(tmpdir(), "pr-desk-cli-"));
after(() => rm(folder, { recursive: true }));

const queueFile = join(folder, "queue.json");
await writeFile(
  queueFile,
  JSON.stringify({
    repo: "llm-exe/llm-exe",
    takenAt: "2026-12-23",
    pullRequests: [
      { ...pullRequest(), diff: smallDiff },
      { ...pullRequest({ number: 8, title: "docs: fix a typo", draft: true }), diff: "+a" },
    ],
  }),
);

let sessions = 0;
/** One person's terminal: every command shares the same saved session. */
function terminal() {
  const dataFolder = join(folder, `data-${(sessions += 1)}`);
  return async (wire: Wire, ...args: string[]) => {
    const printed: string[] = [];
    const errors: string[] = [];
    const code = await onWire(wire, () =>
      main([...args, "--queue", queueFile], {
        print: (text) => printed.push(text),
        printError: (text) => errors.push(text),
        dataFolder,
        today: () => "2026-12-23",
      }),
    );
    return { code, printed: printed.join("\n"), errors: errors.join("\n") };
  };
}
const free = () => scripted([]);

test("lists the queue for free", async () => {
  const { code, printed, errors } = await terminal()(free(), "queue");
  assert.equal(code, 0);
  assert.equal(errors, "");
  assert.equal(
    printed,
    `llm-exe/llm-exe: 2 open pull requests on 2026-12-23

#7      approved       passing     -         fix(parser): keep the last list item
#8      draft          passing     -         docs: fix a typo`,
  );
});

test("reviews, plans and drafts a message, then repeats it all offline", async () => {
  const run = terminal();
  const review = `#7 fix(parser): keep the last list item
  bugfix in parser, risk 2/10, safe for users
  Stops the list parser from dropping its last item.
  - The slice call removed one item too many`;
  const plan = ` 1. MERGE  #7 fix(parser): keep the last list item
            approved, CI passed
 2. HOLD   #8 docs: fix a typo
            still a draft
#7 is small and green.`;
  const message = `2 are open.
#7 fix(parser): keep the last list item
#8 docs: fix a typo (still a draft)`;

  const reviewed = await run(scripted(times(4, answering(goodTriage))), "review", "--limit", "1");
  assert.deepEqual(reviewed, {
    code: 0,
    printed: `${review}\n1 more to review. Run it again to continue.`,
    errors: "4 calls, 400 tokens in, 80 out, about $0.0001",
  });
  assert.equal((await run(scripted([says("#7 is small and green.")]), "plan")).printed, plan);
  assert.equal(
    (await run(scripted([says("{{count}} are open.\n{{ready}}\n{{waiting}}")]), "message", "--to", "Maya")).printed,
    message,
  );

  assert.deepEqual(await run(free(), "review", "--offline"), { code: 0, printed: review, errors: "" });
  assert.deepEqual(await run(free(), "review", "7", "--offline"), { code: 0, printed: review, errors: "" });
  assert.deepEqual(await run(free(), "plan", "--offline"), { code: 0, printed: plan, errors: "" });
  assert.deepEqual(await run(free(), "message", "--offline"), { code: 0, printed: message, errors: "" });
  // The risk from the review shows up in the list.
  assert.match((await run(free(), "queue")).printed, /^#7 .* risk 2 /m);
});

test("asks a question and has the answer ready offline", async () => {
  const run = terminal();
  assert.deepEqual(await run(scripted([says("Nothing \u001b[31mbreaks.")]), "ask", "What breaks?"), {
    code: 0,
    printed: "Nothing breaks.\nAnswered without looking anything up",
    errors: "1 call, 100 tokens in, 20 out, about $0.0000",
  });
  const repeated = await run(free(), "ask", "what breaks?", "--offline");
  assert.deepEqual([repeated.code, repeated.printed], [0, "Nothing breaks."]);
  assert.equal((await run(free(), "ask", "Something else?", "--offline")).code, 3);
});

for (const command of [["review"], ["review", "7"], ["duplicates"], ["ask", "Why?"], ["plan"], ["message"]]) {
  test(`${command.join(" ")} --offline says when nothing is saved`, async () => {
    const { code, printed, errors } = await terminal()(free(), ...command, "--offline");
    assert.equal(code, 3);
    assert.equal(printed, "");
    assert.match(errors, /^No saved .*\nRun the same command once without --offline\.\n\(desk\.nothing_saved\)$/);
  });
}

for (const [args, problem] of [
  [["merge"], 'There is no "merge" command'],
  [["review", "abc"], '"abc" is not a pull request number'],
  [["ask"], "ask needs a question in quotes"],
  [["ask", "what", "breaks"], 'Unexpected "breaks". Quote the question to ask it as one.'],
  [["plan", "7"], '"plan" takes no arguments'],
  [["queue", "--budget", "free"], '--budget should be a number above 0, not "free"'],
  [["queue", "--tokens", "1.5"], '--tokens should be a whole number, not "1.5"'],
  [["queue", "--offline", "--live"], "--offline and --live can't be used together"],
] as const) {
  test(`explains the mistake in "${args.join(" ")}"`, async () => {
    const { code, errors } = await terminal()(free(), ...args);
    assert.equal(code, 2);
    assert.equal(errors, `${problem}\nRun with --help to see every command`);
  });
}

test("refuses an unknown model before anything is sent", async () => {
  const { code, errors } = await terminal()(free(), "plan", "--model", "gemini");
  assert.equal(code, 2);
  assert.match(errors, /^Unknown provider "gemini"/);
});

test("keeps the plan when the budget stops its explanation", async () => {
  const run = terminal();
  const stopped = await run(free(), "plan", "--budget", "0.000001");
  assert.equal(stopped.code, 4);
  assert.match(stopped.printed, /^ 1\. MERGE {2}#7/);
  assert.match(stopped.errors, /Raise the limit with --budget\.\n\(desk\.budget_reached\)$/);
  assert.deepEqual(await run(free(), "plan", "--offline"), {
    code: 0,
    printed: stopped.printed,
    errors: "",
  });
});

test("keeps the reviews it paid for when a later one fails", async () => {
  const run = terminal();
  const replies = times(8, (call: Parameters<ReturnType<typeof answering>>[0]) =>
    JSON.stringify(call.body).includes("#8 docs")
      ? answering({ ...goodTriage, [questions.kind]: errorReply(401, "Bad key") })(call)
      : answering(goodTriage)(call),
  );
  const { code, printed, errors } = await run(scripted(replies), "review");
  assert.equal(code, 1);
  assert.match(printed, /^#7 fix\(parser\)/);
  assert.match(errors, /The kind step failed \(llm\.provider_auth_failed\)\nFailed: #8\n/);
  assert.match((await run(free(), "review", "--offline")).printed, /^#7 fix\(parser\)/);
});

test("checks the screenshot before paying for the review", async () => {
  const missing = join(folder, "missing.png");
  const { code, errors } = await terminal()(free(), "review", "7", "--screenshot", missing);
  assert.equal(code, 1);
  assert.match(errors, /^Could not read .*missing\.png/);
});

test("leaves no half-written files behind", async () => {
  const run = terminal();
  await run(scripted([says("Fine.")]), "ask", "Is it fine?");
  assert.deepEqual(
    (await readdir(folder, { recursive: true })).filter(
      (name) => !/^(data-\d+|(data-\d+\/)?(queue|session)\.json)$/.test(name),
    ),
    [],
  );
});

test("prints help, and says how to get it when there is no command", async () => {
  const io = { print: () => {}, printError: () => {}, dataFolder: "", today: () => "" };
  assert.equal(await main(["--help"], io), 0);
  assert.equal(await main([], io), 2);
});
