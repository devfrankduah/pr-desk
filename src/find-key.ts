import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

/** The variable llm-exe reads for each provider that needs a key. */
export const keyNames = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GEMINI_API_KEY",
  xai: "XAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
};

/**
 * An environment variable wins. Otherwise DESK_KEY_COMMAND runs in a shell with
 * the variable's name in KEY_NAME, and prints the key. What it prints is a
 * secret and its errors may quote one, so neither is ever shown.
 */
export function findKey(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (env[name]) return env[name];
  if (!env.DESK_KEY_COMMAND) return undefined;
  const { status, stdout } = spawnSync(env.DESK_KEY_COMMAND, {
    shell: true,
    env: { ...env, KEY_NAME: name },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 60_000,
  });
  const key = status === 0 ? stdout.trim() : "";
  // A key is one word. fetch rejects anything longer as a header, and its error
  // message quotes the header.
  return /^\S+$/.test(key) ? key : undefined;
}

export const missingKeys = (
  names: string[],
  env: NodeJS.ProcessEnv = process.env,
): string =>
  [
    `No ${names.join(", ")}.`,
    ...(env.DESK_KEY_COMMAND
      ? ["DESK_KEY_COMMAND failed, or didn't print a key and nothing else."]
      : []),
    "Set the variable in your shell or in .env, or set DESK_KEY_COMMAND to a command that prints the key named in $KEY_NAME.",
  ].join(" ");

/** The keys a desk command can use. Empty when it calls no provider. */
export function keysNeeded(args: string[]): string[] {
  const { values, positionals } = parseArgs({
    args,
    // The command itself reports options it doesn't know.
    strict: false,
    allowPositionals: true,
    options: {
      model: { type: "string", default: "openai" },
      panel: { type: "boolean" },
      offline: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.offline || values.help || positionals[0] === "queue") return [];
  if (values.panel) return Object.values(keyNames);
  const provider = String(values.model).split("/")[0];
  return Object.entries(keyNames)
    .filter(
      // Duplicates are found with OpenAI embeddings, whatever model confirms them.
      ([name]) =>
        name === provider || (name === "openai" && positionals.includes("duplicates")),
    )
    .map(([, key]) => key);
}
