// Loaded with --import, because llm-exe reads keys from the environment when
// it is first imported.
import { findKey, keysNeeded, missingKeys } from "./find-key.ts";

const missing: string[] = [];
for (const name of keysNeeded(process.argv.slice(2))) {
  const key = findKey(name);
  if (key) process.env[name] = key;
  else missing.push(name);
}
if (missing.length > 0) console.error(missingKeys(missing));
