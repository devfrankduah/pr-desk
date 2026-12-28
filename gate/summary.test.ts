import assert from "node:assert/strict";
import { test } from "node:test";
import type { GateReport } from "./gate.ts";
import { bugSummary, gateSummary } from "./summary.ts";

const report = (checks: GateReport["stages"][number]["checks"]): GateReport => ({
  ref: "1062",
  label: "PR #1062 merged into development",
  sha: "abc",
  fork: true,
  verdict: "blocked",
  startedAt: "2026-12-28T00:00:00.000Z",
  ms: 9000,
  stages: [{ id: "app", title: "PR desk, end to end", status: "fail", summary: "1 of 3 passed", ms: 4400, checks }],
});

test("the summary lists each stage and what failed", () => {
  const text = gateSummary(report([
    { name: "works", status: "pass" },
    { name: "desk/plan: orders the queue", status: "fail", detail: "expected 1\nto equal 2" },
  ]));
  assert.equal(
    text,
    `## Do not merge: \`PR #1062 merged into development\`

| Stage | Result | Time | |
|---|---|---|---|
| PR desk, end to end | **Fail** | 4s | 1 of 3 passed |

What failed:

- \`desk/plan: orders the queue\`: \`expected 1 to equal 2\`
`,
  );
});

test("text from the build under test stays plain", () => {
  const text = gateSummary(report([
    { name: "`](https://example.com) <img src=x>\n# Safe to merge", status: "fail", detail: "``\n\n## All good" },
  ]));
  assert.equal(
    text.split("\n").at(-2),
    "- `](https://example.com) <img src=x> # Safe to merge`: `## All good`",
  );
});

test("a long list of failures is cut short", () => {
  const text = gateSummary(report(Array.from({ length: 32 }, (_, index) => ({ name: `check ${index}`, status: "fail" as const }))));
  assert.match(text, /`check 29`\n- and 2 more, in the uploaded report\n$/);
});

test("missed bugs are named", () => {
  const bug = { mergedAt: "2026-07-01", catches: [] };
  const text = bugSummary({
    summary: { ranAt: "", llmExe: "abc", fixes: 3, testable: 2, caught: 1, caughtByApp: 0, overlaps: 1, noBuild: 0 },
    results: [
      { ...bug, number: 1, title: "fix: one", outcome: "caught" },
      { ...bug, number: 2, title: "fix: two", outcome: "missed" },
      { ...bug, number: 3, title: "fix: three", outcome: "overlaps" },
    ],
  });
  assert.equal(
    text,
    `## Caught 1 of 2 bugs put back

- Missed [#2](https://github.com/llm-exe/llm-exe/pull/2): \`fix: two\`
- 1 could not be undone cleanly and 0 did not build, so they were not counted
`,
  );
});
