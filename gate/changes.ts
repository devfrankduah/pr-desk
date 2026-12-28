import type { Check } from "./stages.ts";

/** Code that ships. A pull request that leaves it alone can't change a check. */
export const isLibraryCode = (file: string): boolean =>
  file.startsWith("src/") && !file.endsWith(".test.ts");

/** A known bug counts as a pass so it doesn't block, but it doesn't work. */
const works = ({ status, detail }: Check): boolean =>
  status !== "fail" && !/^Known( llm-exe bug)?:/.test(detail ?? "");

/**
 * Compares the same checks on development and on the pull request. The gate
 * can't vouch for a change that no check notices, so it says so.
 */
export function changeChecks(
  before: Check[],
  after: Check[],
  libraryFiles: string[],
): { checks: Check[]; summary: string } {
  const onDevelopment = new Map(before.map((check) => [check.name, check]));
  const names = new Set(after.map(({ name }) => name));
  const changed = after.flatMap((check) => {
    const old = onDevelopment.get(check.name);
    return old && works(old) !== works(check) ? [check] : [];
  });
  const gone = before.filter(({ name }) => !names.has(name));
  const added = after.filter(({ name }) => !onDevelopment.has(name));
  const fixed = changed.filter(works).length;

  const checks: Check[] = [
    ...changed.map((check): Check =>
      works(check)
        ? { name: check.name, status: "pass", detail: "Fixed by this change." }
        : { name: check.name, status: "warn", detail: "Broken by this change." },
    ),
    ...gone.map(({ name }): Check => ({
      name,
      status: "warn",
      detail: "Runs on development, but not with this change.",
    })),
    ...added.map(({ name }): Check => ({ name, status: "pass", detail: "Only runs with this change." })),
  ];
  if (checks.length > 0) {
    const counts = {
      fixed,
      broken: changed.length - fixed,
      added: added.length,
      gone: gone.length,
    };
    const summary = Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([word, count]) => `${count} ${word}`)
      .join(", ");
    return { checks, summary };
  }
  if (libraryFiles.length === 0) {
    return { checks: [{ name: "Changes no library code", status: "pass" }], summary: "No library code" };
  }
  const named = libraryFiles.slice(0, 5).join(", ");
  const more = libraryFiles.length > 5 ? ` and ${libraryFiles.length - 5} more` : "";
  return {
    checks: [
      {
        name: "A check notices what this changes",
        status: "warn",
        detail: `It changes ${named}${more}, and every check gives the same result without it. Add a check that fails on development.`,
      },
    ],
    summary: "No check noticed it",
  };
}
