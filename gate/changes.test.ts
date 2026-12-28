import assert from "node:assert/strict";
import { test } from "node:test";
import { changeChecks, isLibraryCode } from "./changes.ts";
import type { Check } from "./stages.ts";

const check = (name: string, status: Check["status"], detail?: string): Check => ({ name, status, detail });

test("names each check whose result the pull request changes", () => {
  const before = [
    check("a: known bug", "pass", "Known llm-exe bug: wrong number"),
    check("a: works", "pass"),
    check("a: was broken", "fail"),
    check("a: same", "pass"),
    check("a: removed", "pass"),
  ];
  const after = [
    check("a: known bug", "warn"),
    check("a: works", "fail", "expected 1"),
    check("a: was broken", "pass"),
    check("a: same", "pass"),
    check("a: added", "pass"),
  ];
  assert.deepEqual(changeChecks(before, after, ["src/llm/call.ts"]), {
    checks: [
      { name: "a: known bug", status: "pass", detail: "Fixed by this change." },
      { name: "a: works", status: "warn", detail: "Broken by this change." },
      { name: "a: was broken", status: "pass", detail: "Fixed by this change." },
      { name: "a: removed", status: "warn", detail: "Runs on development, but not with this change." },
      { name: "a: added", status: "pass", detail: "Only runs with this change." },
    ],
    summary: "2 fixed, 1 broken, 1 added, 1 gone",
  });
});

test("warns when library code changes and no check notices", () => {
  const same = [check("a: same", "pass")];
  const { checks, summary } = changeChecks(same, same, ["src/llm/call.ts", "src/state/item.ts"]);
  assert.equal(summary, "No check noticed it");
  assert.deepEqual(checks, [
    {
      name: "A check notices what this changes",
      status: "warn",
      detail:
        "It changes src/llm/call.ts, src/state/item.ts, and every check gives the same result without it. Add a check that fails on development.",
    },
  ]);
});

test("names only the first few files of a large change", () => {
  const same = [check("a: same", "pass")];
  const files = Array.from({ length: 7 }, (_, index) => `src/${index}.ts`);
  const [warning] = changeChecks(same, same, files).checks;
  assert.equal(
    warning?.detail,
    "It changes src/0.ts, src/1.ts, src/2.ts, src/3.ts, src/4.ts and 2 more, and every check gives the same result without it. Add a check that fails on development.",
  );
});

test("says nothing is missing when no library code changes", () => {
  const same = [check("a: same", "pass")];
  assert.deepEqual(changeChecks(same, same, []), {
    checks: [{ name: "Changes no library code", status: "pass" }],
    summary: "No library code",
  });
});

test("a change in the error of a check that fails either way isn't a change", () => {
  const { summary } = changeChecks([check("a", "fail", "one")], [check("a", "fail", "two")], ["src/a.ts"]);
  assert.equal(summary, "No check noticed it");
});

test("a fixed bug that comes back is broken again", () => {
  const { summary } = changeChecks(
    [check("a", "warn", "Marked as a known llm-exe bug, but it passes now.")],
    [check("a", "pass", "Known llm-exe bug: wrong number")],
    ["src/a.ts"],
  );
  assert.equal(summary, "1 broken");
});

test("tests and test helpers aren't library code", () => {
  assert.equal(isLibraryCode("src/llm/call.ts"), true);
  for (const file of [
    "src/llm/call.test.ts",
    "src/utils/mock.helpers.test.ts",
    "docs/llm/openai.md",
    ".github/workflows/test.yml",
    "readme.md",
    "package.json",
    "package-lock.json",
  ]) {
    assert.equal(isLibraryCode(file), false, file);
  }
});
