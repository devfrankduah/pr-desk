import type { TestEvent } from "node:test/reporters";

/** One JSON line per finished check, for the gate to read. */
export default async function* reporter(source: AsyncIterable<TestEvent>) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { name, file, details, todo, skip, nesting } = event.data;
    if (details.type === "suite") continue;
    const error = event.type === "test:fail" ? event.data.details.error : null;
    // A parent only repeats what its failed child already said.
    if (error && "failureType" in error && error.failureType === "subtestsFailed") {
      continue;
    }
    const reason = error?.cause instanceof Error ? error.cause : error;
    yield `${JSON.stringify({
      file,
      name,
      nesting,
      passed: event.type === "test:pass",
      todo: todo ?? false,
      skipped: Boolean(skip),
      ms: Math.round(details.duration_ms),
      error: reason ? String(reason.message ?? reason).slice(0, 1500) : null,
    })}\n`;
  }
}
