import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { entryPoints, isPublishedFile, moduleFiles } from "./build.ts";
import { readCoverage } from "./coverage.ts";
import { commandChecks } from "./stages.ts";
import { publicTypes, sharedDeclarations } from "./surface.ts";

async function inFolder(files: Record<string, string>, run: (folder: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "pr-desk-build-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(folder, name)), { recursive: true });
      await writeFile(join(folder, name), text);
    }
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("finds the modules of a build that is split into several files", () =>
  inFolder(
    { "index.mjs": "", "chunk-A.mjs": "", "config/node.mjs": "", "index.js": "", "index.mjs.map": "", "index.d.mts": "" },
    async (dist) => assert.deepEqual(await moduleFiles(dist), ["chunk-A.mjs", "config/node.mjs", "index.mjs"]),
  ));

test("adds up which lines ran across every file of the build", () => {
  const map = (source: string) => JSON.stringify({ version: 3, sources: [source], names: [], mappings: "AAAA;AACA" });
  const ranges = (count: number) => [{ ranges: [{ startOffset: 0, endOffset: 12, count: 1 }, { startOffset: 6, endOffset: 12, count }] }];
  const url = (name: string) => `file:///app/node_modules/llm-exe/dist/${name}`;
  return inFolder(
    {
      "dist/index.mjs": "one();\ntwo();",
      "dist/index.mjs.map": map("../src/index.ts"),
      "dist/config/node.mjs": "one();\ntwo();",
      "dist/config/node.mjs.map": map("../../src/config/node.ts"),
      "dist/cli.mjs": "one();\ntwo();",
      "dist/cli.mjs.map": map("../src/cli.ts"),
      "coverage/1.json": JSON.stringify({
        result: [
          { url: url("index.mjs"), functions: ranges(1) },
          { url: url("config/node.mjs"), functions: ranges(0) },
          { url: "file:///app/node_modules/other/dist/index.mjs", functions: ranges(1) },
        ],
      }),
    },
    async (folder) => {
      const files = await readCoverage(join(folder, "coverage"), join(folder, "dist"));
      assert.deepEqual(
        files.sort((a, b) => a.file.localeCompare(b.file)),
        [
          { file: "src/cli.ts", covered: 0, total: 2, missed: [1, 2] },
          { file: "src/config/node.ts", covered: 1, total: 2, missed: [2] },
          { file: "src/index.ts", covered: 2, total: 2, missed: [] },
        ],
      );
    },
  );
});

test("a type is public whether or not the build marks it as one", () => {
  const declarations = `import { B as BaseLlm } from './types-X.js';
export { Dialogue } from './types-X.js';
declare const index_helper: typeof helper;
declare namespace index {
  export { index_helper as helper };
}
export { BaseLlm, type LlmKey, type Inner as Outer, useLlm, index as utils };`;
  assert.deepEqual(publicTypes(declarations, ["Dialogue", "useLlm", "utils"]), ["BaseLlm", "LlmKey", "Outer"]);
});

test("finds the declarations a build shares between its files", () => {
  const declarations = `import { B } from './types-X.js';
export { C } from './types-X.js';
import { D } from './types-Y';
import { E } from 'json-schema-to-ts';`;
  assert.deepEqual(sharedDeclarations(declarations), ["types-X.d.ts", "types-Y.d.ts"]);
});

test("reads the entry points people can import", () => {
  assert.deepEqual(entryPoints({}), ["llm-exe"]);
  assert.deepEqual(entryPoints({ exports: { ".": {}, "./node": {}, "./package.json": "./package.json" } }), [
    "llm-exe",
    "llm-exe/node",
  ]);
});

test("a package holds built code and nothing else", () => {
  const files = ["dist/index.js", "dist/chunk-A.mjs", "dist/cli/cli.d.ts", "package.json", "README.md", "LICENSE"];
  const strays = ["dist/index.mjs.map", "dist/a.test.js", "src/index.ts", ".env", "dist/notes.txt", "dist/types.ts"];
  assert.deepEqual([...files, ...strays].filter((file) => !isPublishedFile(file)), strays);
});

test("catches a command that prints the project's version instead of its own", () => {
  const print = (real: string) => `
    const { readFileSync, realpathSync } = require("node:fs");
    const { dirname, resolve } = require("node:path");
    const script = ${real};
    console.log(JSON.parse(readFileSync(resolve(dirname(script), "../../package.json"), "utf8")).version);`;
  return inFolder(
    {
      "package.json": '{"version":"7.7.7"}',
      "node_modules/llm-exe/package.json": '{"version":"3.1.0"}',
      "node_modules/llm-exe/dist/cli/good.js": print("realpathSync(process.argv[1])"),
      "node_modules/llm-exe/dist/cli/bad.js": print("process.argv[1]"),
      "node_modules/.bin/keep": "",
    },
    async (app) => {
      for (const command of ["good", "bad"]) {
        await symlink(`../llm-exe/dist/cli/${command}.js`, join(app, "node_modules/.bin", command));
      }
      const checks = await commandChecks({ version: "3.1.0", bin: { good: "", bad: "" } }, app);
      assert.deepEqual(
        checks.map(({ status, detail }) => [status, detail]),
        [["pass", "3.1.0, and the package is 3.1.0"], ["fail", "7.7.7, and the package is 3.1.0"]],
      );
    },
  );
});
