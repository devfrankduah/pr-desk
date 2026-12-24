import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * Records real provider replies for the scenarios named on the command line.
 * Keys go from AWS straight into the child process and are never printed.
 * Every file written is then searched for them.
 */
const profile = process.env.DESK_AWS_PROFILE ?? "default";
const secretPath = process.env.DESK_SECRET_PATH ?? "/pr-desk-keys";
const keyNames = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "DEEPSEEK_API_KEY"];

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: npm run record -- scenarios/desk/<name>.test.ts [more files]");
  process.exit(1);
}

const keys = Object.fromEntries(
  keyNames.map((name) => [
    name,
    process.env[name] ??
      execFileSync(
        "aws",
        ["ssm", "get-parameter", "--name", `${secretPath}/${name}`, "--with-decryption", "--query", "Parameter.Value", "--output", "text", "--profile", profile, "--region", "us-west-2"],
        { encoding: "utf8" },
      ).trim(),
  ]),
);

const { status } = spawnSync(
  "node",
  ["--import", "./testing/setup.ts", "--test", "--test-concurrency=1", ...files],
  { stdio: "inherit", env: { ...process.env, ...keys, DESK_WIRE: "record" } },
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
