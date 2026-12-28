import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findKey, keysNeeded, missingKeys } from "../../src/find-key.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
// Every command here is a fake. None of them can reach a real key.
const prints = `printf ' not-real-%s \\n' "$KEY_NAME"`;
const quiet = { PATH: process.env.PATH, HOME: process.env.HOME };

for (const [name, env, key] of [
  ["the variable wins over the command", { OPENAI_API_KEY: "mine", DESK_KEY_COMMAND: prints }, "mine"],
  ["the command fills in for a missing variable", { DESK_KEY_COMMAND: prints }, "not-real-OPENAI_API_KEY"],
  ["an empty variable counts as missing", { OPENAI_API_KEY: "", DESK_KEY_COMMAND: prints }, "not-real-OPENAI_API_KEY"],
  ["neither is set", {}, undefined],
  ["the command prints nothing", { DESK_KEY_COMMAND: "true" }, undefined],
  ["the command prints only a newline", { DESK_KEY_COMMAND: "echo" }, undefined],
  ["the command fails after printing", { DESK_KEY_COMMAND: "echo half; exit 3" }, undefined],
  ["the command doesn't exist", { DESK_KEY_COMMAND: "no-such-command-here" }, undefined],
  ["the command prints a warning with the key", { DESK_KEY_COMMAND: "echo old version; echo key" }, undefined],
] as const) {
  test(`finds the right key when ${name}`, () => {
    assert.equal(findKey("OPENAI_API_KEY", { ...quiet, ...env }), key);
  });
}

for (const [command, names] of [
  ["", ["OPENAI_API_KEY"]],
  ["review 7", ["OPENAI_API_KEY"]],
  ["review 7 --repo a/b --live --model anthropic", ["ANTHROPIC_API_KEY"]],
  ["ask Why? --model=google/gemini-9", ["GEMINI_API_KEY"]],
  ["--limit 3 duplicates --model xai", ["OPENAI_API_KEY", "XAI_API_KEY"]],
  ["plan --model ollama", []],
  ["plan --offline", []],
  ["queue --live", []],
  ["-h", []],
  [
    "review 7 --panel",
    ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "DEEPSEEK_API_KEY"],
  ],
] as const) {
  test(`"${command}" looks up ${names.length === 0 ? "no key" : names.join(", ")}`, () => {
    assert.deepEqual(keysNeeded(command.split(" ").filter(Boolean)), names);
  });
}

async function inFolder(work: (folder: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "pr-desk-keys-"));
  try {
    await work(folder);
  } finally {
    await rm(folder, { recursive: true });
  }
}

test("hands the key to the desk without showing it, and says what to set when there is none", () =>
  inFolder(async (folder) => {
    const script = join(folder, "command.mjs");
    await writeFile(script, `console.log("length", process.env.OPENAI_API_KEY?.length);`);
    const run = (env: Record<string, string>) => {
      const { stdout, stderr } = spawnSync(
        process.execPath,
        ["--import", join(root, "src/keys.ts"), script, "plan"],
        { encoding: "utf8", env: { ...quiet, ...env } },
      );
      return { stdout, stderr };
    };
    assert.deepEqual(run({ DESK_KEY_COMMAND: `echo secret-warning >&2; ${prints}` }), {
      stdout: "length 23\n",
      stderr: "",
    });
    const advice =
      "Set the variable in your shell or in .env, or set DESK_KEY_COMMAND to a command that prints the key named in $KEY_NAME.";
    assert.deepEqual(run({}), {
      stdout: "length undefined\n",
      stderr: `No OPENAI_API_KEY. ${advice}\n`,
    });
    assert.deepEqual(run({ DESK_KEY_COMMAND: "echo secret; echo secret-reason >&2; exit 1" }), {
      stdout: "length undefined\n",
      stderr: `No OPENAI_API_KEY. DESK_KEY_COMMAND failed, or didn't print a key and nothing else. ${advice}\n`,
    });
  }));

/** Runs the recorder in its own folder, on one scenario that calls nobody. */
async function record(folder: string, scenario: string, env: Record<string, string>) {
  await writeFile(join(folder, "package.json"), `{"type":"module"}`);
  await cp(join(root, "testing"), join(folder, "testing"), { recursive: true });
  await mkdir(join(folder, "src"));
  await cp(join(root, "src/find-key.ts"), join(folder, "src/find-key.ts"));
  await mkdir(join(folder, "fixtures"));
  await writeFile(join(folder, "fixtures/clean.json"), `{"key":"[OPENAI_API_KEY]"}`);
  await writeFile(join(folder, "probe.test.ts"), scenario);
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["testing/record.ts", "probe.test.ts"],
    { cwd: folder, encoding: "utf8", env: { ...quiet, ...env } },
  );
  return { status, printed: stdout + stderr, fixtures: await readdir(join(folder, "fixtures"), { recursive: true }) };
}

test("the recorder deletes a fixture with a key in it, and never prints the key", () =>
  inFolder(async (folder) => {
    const scenario = `
import { writeFileSync } from "node:fs";
writeFileSync("fixtures/leak.json", JSON.stringify([process.env.XAI_API_KEY, process.env.DESK_WIRE]));`;
    const { status, printed, fixtures } = await record(folder, scenario, { DESK_KEY_COMMAND: prints });
    assert.equal(status, 1);
    assert.deepEqual(fixtures, ["clean.json"]);
    assert.match(printed, /Deleted 1 fixtures that contained a key: fixtures\/leak\.json\n$/);
    assert.doesNotMatch(printed, /not-real/);
  }));

test("the recorder runs with one key, and names the ones it couldn't find", () =>
  inFolder(async (folder) => {
    const scenario = `
import { equal } from "node:assert/strict";
import { test } from "node:test";
test("keys", () => {
  equal(process.env.OPENAI_API_KEY, "mine-0000");
  equal(process.env.XAI_API_KEY, "missing");
});`;
    const { status, printed, fixtures } = await record(folder, scenario, { OPENAI_API_KEY: "mine-0000" });
    assert.equal(status, 0, printed);
    assert.deepEqual(fixtures, ["clean.json"]);
    assert.ok(printed.includes(missingKeys(["ANTHROPIC_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "DEEPSEEK_API_KEY"], {})));
  }));

test("the recorder saves nothing from a scenario that reaches the call limit", () =>
  inFolder(async (folder) => {
    // Answers in place of every provider, so this can't reach one.
    await writeFile(join(folder, "offline.mjs"), `globalThis.fetch = async () => new Response("{}");`);
    const scenario = `
import { test } from "node:test";
import { matchesSnapshot } from "./testing/snapshot.ts";
import { cassette } from "./testing/wire.ts";
for (const [name, calls] of [["short", 1], ["long", 2]]) test(name, async () => {
  const wire = cassette(name);
  try {
    for (let call = 0; call < calls; call += 1) await fetch("https://provider.test").catch(() => {});
    matchesSnapshot(name, "done");
    wire.assertClean();
  } finally {
    wire.restore();
  }
});`;
    const { status, printed, fixtures } = await record(folder, scenario, {
      OPENAI_API_KEY: "mine-0000",
      DESK_RECORD_LIMIT: "2",
      NODE_OPTIONS: `--import ${join(folder, "offline.mjs")}`,
    });
    assert.equal(status, 1);
    assert.match(printed, /Stopped recording after 2 calls\. DESK_RECORD_LIMIT raises that\./);
    assert.deepEqual(fixtures.sort(), [
      "cassettes", "cassettes/short.json", "clean.json", "expected", "expected/short.json",
    ]);
  }));

test("the recorder stops without any key", () =>
  inFolder(async (folder) => {
    const { status, printed } = await record(folder, "throw new Error('ran');", {});
    assert.equal(status, 1);
    assert.match(printed, /^No OPENAI_API_KEY, ANTHROPIC_API_KEY, [^\n]*\n$/);
  }));
