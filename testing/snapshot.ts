import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { recordingFailed, wireMode } from "./wire.ts";

const snapshotDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/expected",
);

/**
 * Compares what the app produced from a recorded reply with what it produced
 * on the day of the recording. Written only in record mode, so a replay can
 * never approve its own output.
 */
export function matchesSnapshot(name: string, value: unknown): void {
  const file = join(snapshotDir, `${name}.json`);
  const plain: unknown = JSON.parse(JSON.stringify(value));
  if (wireMode === "record") {
    if (recordingFailed()) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(plain, null, 2)}\n`);
    return;
  }
  if (!existsSync(file)) throw new Error(`No snapshot at ${file}`);
  assert.deepEqual(plain, JSON.parse(readFileSync(file, "utf8")));
}
