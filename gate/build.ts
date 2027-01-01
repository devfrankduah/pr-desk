import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";

export type Manifest = {
  version?: string;
  dependencies?: Record<string, string>;
  exports?: Record<string, unknown>;
  bin?: Record<string, string>;
};

/**
 * Every ES module of a build, since one with several entry points shares code
 * between files. Links are left out: a build could point one at a private file.
 */
export async function moduleFiles(dist: string): Promise<string[]> {
  const entries = await readdir(dist, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
    .map((entry) => relative(dist, join(entry.parentPath, entry.name)))
    .sort();
}

/** What people can import: "llm-exe", and any path the package adds to it. */
export const entryPoints = ({ exports = { ".": {} } }: Manifest): string[] =>
  Object.keys(exports)
    .filter((path) => !path.endsWith(".json"))
    .map((path) => path.replace(/^\./, "llm-exe"));

export const isPublishedFile = (file: string): boolean =>
  /^(dist\/.+\.(js|mjs|d\.ts|d\.mts)|package\.json|readme\.md|license)$/i.test(file) &&
  !/\.test\./.test(file);
