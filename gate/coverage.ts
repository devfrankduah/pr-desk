import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { TraceMap, eachMapping } from "@jridgewell/trace-mapping";
import { moduleFiles } from "./build.ts";

export type FileCoverage = { file: string; covered: number; total: number; missed: number[] };

type V8Range = { startOffset: number; endOffset: number; count: number };
type V8Script = { url: string; functions: { ranges: V8Range[] }[] };

/**
 * Which lines of llm-exe's source ran, from the raw records Node leaves in
 * NODE_V8_COVERAGE. Coverage tools skip node_modules, and that is exactly
 * where the build under test is installed.
 */
export async function readCoverage(coverageDir: string, mappedDist: string): Promise<FileCoverage[]> {
  const modules = new Map<string, { code: string; ran: Uint8Array }>();
  for (const file of await moduleFiles(mappedDist)) {
    const code = await readFile(join(mappedDist, file), "utf8");
    modules.set(file, { code, ran: new Uint8Array(code.length) });
  }
  let records = 0;
  for (const name of await readdir(coverageDir)) {
    const { result } = JSON.parse(await readFile(join(coverageDir, name), "utf8")) as { result: V8Script[] };
    for (const script of result) {
      const module = modules.get(script.url.split("/node_modules/llm-exe/dist/")[1] ?? "");
      if (!module) continue;
      records += 1;
      const { ran } = module;
      const here = new Uint8Array(ran.length);
      // Outer ranges come before the ranges inside them, so later ones win.
      for (const { ranges } of script.functions) {
        for (const { startOffset, endOffset, count } of ranges) {
          here.fill(count > 0 ? 1 : 0, startOffset, endOffset);
        }
      }
      for (let index = 0; index < ran.length; index += 1) ran[index]! |= here[index]!;
    }
  }
  if (records === 0) throw new Error("No scenario process loaded llm-exe");

  const files = new Map<string, Map<number, boolean>>();
  for (const [name, { code, ran }] of modules) {
    const lineStarts = [0];
    for (let index = 0; index < code.length; index += 1) {
      if (code.charCodeAt(index) === 10) lineStarts.push(index + 1);
    }
    const map = new TraceMap(await readFile(join(mappedDist, `${name}.map`), "utf8"));
    eachMapping(map, ({ source, originalLine, generatedLine, generatedColumn }) => {
      if (source === null || originalLine === null) return;
      const file = source.replace(/^.*?(?=src\/)/, "");
      const lines = files.get(file) ?? new Map<number, boolean>();
      files.set(file, lines);
      const executed = ran[(lineStarts[generatedLine - 1] ?? 0) + generatedColumn] === 1;
      lines.set(originalLine, lines.get(originalLine) === true || executed);
    });
  }
  return [...files]
    .filter(([file]) => file.startsWith("src/"))
    .map(([file, lines]) => ({
      file,
      total: lines.size,
      covered: [...lines.values()].filter(Boolean).length,
      missed: [...lines].filter(([, hit]) => !hit).map(([line]) => line).sort((a, b) => a - b),
    }));
}
