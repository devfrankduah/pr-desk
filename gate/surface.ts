import { readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Candidate } from "./candidate.ts";
import { mustRun } from "./process.ts";

/** Every public name in an llm-exe build, grouped by kind. */
export type Surface = Record<string, string[]>;

// Read through the package's own errors and prototypes, so the list comes
// from the build under test and not from a copy kept here.
const probe = `
import * as exe from "llm-exe";
const own = (value) => Object.getOwnPropertyNames(value.prototype).filter((name) => name !== "constructor" && !name.startsWith("_"));
const listed = (attempt, key) => { try { attempt(); } catch (error) { return error.context?.[key] ?? []; } return []; };
const dialogue = exe.createDialogue("probe").constructor;
const names = {
  exports: Object.keys(exe).filter((name) => name !== "default" && name !== "module.exports"),
  utils: Object.keys(exe.utils),
  guards: Object.keys(exe.guards),
  parsers: listed(() => exe.createParser("none"), "availableParsers"),
  providers: listed(() => exe.useLlm("none"), "availableProviders"),
  embeddings: listed(() => exe.createEmbedding("none", {}), "availableProviders"),
  dialogueMethods: own(dialogue),
  stateMethods: [...own(Object.getPrototypeOf(exe.DefaultState)), ...own(exe.DefaultState)],
  stateItemMethods: own(exe.BaseStateItem),
  chatPromptMethods: [...own(exe.BasePrompt), ...own(exe.ChatPrompt)],
  executorMethods: own(exe.BaseExecutor),
};
console.log(JSON.stringify(names));
`;

/**
 * The names in the declarations' export list that don't exist when the code
 * runs. A build marks only some of them with "type", so that can't tell.
 */
export function publicTypes(declarations: string, runtimeNames: string[]): string[] {
  const running = new Set(runtimeNames);
  // Lines that start with "export": a namespace's own list is indented.
  return [...declarations.matchAll(/^export \{([^}]*)\}/gm)]
    .flatMap((match) => (match[1] ?? "").split(","))
    .map((entry) => entry.trim().replace(/^type /, "").split(" as ").at(-1) ?? "")
    .filter((name) => name !== "" && !running.has(name));
}

/** The files that hold what index.d.ts shares with other entry points. */
export const sharedDeclarations = (declarations: string): string[] => [
  ...new Set([...declarations.matchAll(/ from '\.\/([\w-]+)(?:\.js)?'/g)].map((match) => `${match[1]}.d.ts`)),
];

export async function readSurface(candidate: Candidate, app: string): Promise<Surface> {
  const output = await mustRun("node", ["--input-type=module", "-e", probe], {
    cwd: app,
    untrusted: { writes: [] },
  });
  const surface = JSON.parse(output.trim().split("\n").at(-1) ?? "{}") as Surface;

  const dist = join(app, "node_modules/llm-exe/dist");
  const index = await readFile(join(dist, "index.d.ts"), "utf8");
  const shared = sharedDeclarations(index).map((file) => readFile(join(dist, file), "utf8"));
  const types = [index, ...(await Promise.all(shared))].join("\n");
  // They exist when the code runs, but consumers can't call them.
  const hidden = new Set(
    [...types.matchAll(/^\s+(?:private|protected) (\w+)/gm)].map((match) => match[1]),
  );
  for (const [kind, names] of Object.entries(surface)) {
    if (kind.endsWith("Methods")) surface[kind] = names.filter((name) => !hidden.has(name));
  }
  const errorBlock = /type ErrorContextByCode = \{([\s\S]*?)\n\};/.exec(types)?.[1] ?? "";
  const helperIndex = join(candidate.source, "src/utils/modules/handlebars/helpers/index.ts");
  const helpers = existsSync(helperIndex)
    ? [...(await readFile(helperIndex, "utf8")).matchAll(/export \{ (?:\w+ as )?(\w+) \}/g)].map((match) => match[1] ?? "")
    : [];
  surface.types = publicTypes(index, surface.exports ?? []);
  surface.errorCodes = [...errorBlock.matchAll(/^\s+"([^"]+)":/gm)].map((match) => match[1] ?? "");
  surface.templateHelpers = helpers;

  for (const [kind, names] of Object.entries(surface)) {
    if (names.length === 0) throw new Error(`Found no ${kind} in this build`);
    surface[kind] = [...new Set(names)].sort();
  }
  return surface;
}

export async function compareSurface(surface: Surface, acceptedFile: string) {
  const accepted = existsSync(acceptedFile)
    ? (JSON.parse(await readFile(acceptedFile, "utf8")) as Surface)
    : {};
  const flat = (from: Surface) =>
    new Set(Object.entries(from).flatMap(([kind, names]) => names.map((name) => `${kind}: ${name}`)));
  const now = flat(surface);
  const before = flat(accepted);
  return {
    added: [...now].filter((name) => !before.has(name)),
    removed: [...before].filter((name) => !now.has(name)),
  };
}

export const acceptSurface = (surface: Surface, acceptedFile: string) =>
  writeFile(acceptedFile, `${JSON.stringify(surface, null, 2)}\n`);

export async function unusedNames(surface: Surface, app: string): Promise<string[]> {
  const files = await Promise.all(
    ["src", "scenarios", "types"].map(async (folder) => {
      const entries = await readdir(join(app, folder), { recursive: true });
      return Promise.all(
        entries.filter((file) => file.endsWith(".ts")).map((file) => readFile(join(app, folder, file), "utf8")),
      );
    }),
  );
  const code = files.flat().join("\n");
  const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Object.entries(surface).flatMap(([kind, names]) =>
    names
      .filter((name) => !new RegExp(`(?<![\\w.-])${escape(name)}(?![\\w-])|\\.${escape(name)}(?![\\w-])`).test(code))
      .map((name) => `${kind}: ${name}`),
  );
}
