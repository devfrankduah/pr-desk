import { readFile } from "node:fs/promises";
import { createLlmExecutor, createParser, defineSchema } from "llm-exe";
import type { Desk } from "./desk.ts";
import { ScreenshotError } from "./errors.ts";
import { screenshotPrompt } from "./prompts.ts";
import type { PullRequest } from "./queue.ts";

const screenshotSchema = defineSchema({
  type: "object",
  properties: {
    shows: { type: "string", description: "what the picture is, in one line" },
    text: { type: "string", description: "the text in it, word for word" },
    looksBroken: {
      type: "boolean",
      description: "true if it shows a failure or an error",
    },
  },
  required: ["shows", "text", "looksBroken"],
});

const maxBytes = 3 * 1024 * 1024;
// Checked by content, because an extension is only a claim.
const signatures: [mediaType: string, start: string][] = [
  ["image/png", "89504e47"],
  ["image/jpeg", "ffd8ff"],
  ["image/gif", "47494638"],
];

export async function loadScreenshot(file: string): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (cause) {
    throw new ScreenshotError(`Could not read ${file}`, { cause });
  }
  if (bytes.length > maxBytes) {
    throw new ScreenshotError(`${file} is larger than 3 MB`);
  }
  const start = bytes.subarray(0, 8).toString("hex");
  const mediaType = signatures.find(([, signature]) =>
    start.startsWith(signature),
  )?.[0];
  if (!mediaType) {
    throw new ScreenshotError(`${file} is not a PNG, JPEG or GIF`);
  }
  return `data:${mediaType};base64,${bytes.toString("base64")}`;
}

export function readScreenshot(
  { model, ledger }: Pick<Desk, "model" | "ledger">,
  pullRequest: Pick<PullRequest, "number" | "title">,
  imageDataUri: string,
) {
  return createLlmExecutor(
    {
      name: "screenshot",
      llm: ledger.meter(model),
      prompt: screenshotPrompt(imageDataUri),
      parser: createParser("json", { schema: screenshotSchema, match: "extract" }),
    },
    { hooks: ledger.hooks(model) },
  ).execute(
    { title: pullRequest.title, schema: screenshotSchema },
    { traceId: ledger.traceFor(pullRequest.number) },
  );
}
