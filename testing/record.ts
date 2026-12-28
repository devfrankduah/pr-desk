import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { findKey, keyNames, missingKeys } from "../src/find-key.ts";

/**
 * Records real provider replies for the scenarios named on the command line.
 * Keys go straight into the child process and are never printed. Every file
 * written is then searched for them.
 */
const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: npm run record -- scenarios/desk/<name>.test.ts [more files]");
  process.exit(1);
}

const keys: Record<string, string> = {};
// Without a key, llm-exe makes no call to most providers, and the recording
// would be saved without them. This one gets a refusal instead, and a recording
// with a refusal in it is never saved.
const refused: Record<string, string> = {};
for (const name of Object.values(keyNames)) {
  const key = findKey(name);
  if (key) keys[name] = key;
  else refused[name] = "missing";
}
const missing = Object.keys(refused);
if (missing.length > 0) console.error(missingKeys(missing));
if (Object.keys(keys).length === 0) process.exit(1);

const { status } = spawnSync(
  "node",
  ["--import", "./testing/setup.ts", "--test", "--test-concurrency=1", ...files],
  { stdio: "inherit", env: { ...process.env, ...refused, ...keys, DESK_WIRE: "record" } },
);

const fixtures = readdirSync("fixtures", { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".json"))
  .map((file) => join("fixtures", file));
const leaked = fixtures.filter((file) => {
  const text = readFileSync(file, "utf8");
  return Object.values(keys).some((key) => text.includes(key));
});
for (const file of leaked) rmSync(file);
console.log(
  leaked.length === 0
    ? `Searched ${fixtures.length} fixtures: no key in any of them.`
    : `Deleted ${leaked.length} fixtures that contained a key: ${leaked.join(", ")}`,
);
process.exitCode = leaked.length > 0 ? 1 : (status ?? 1);
