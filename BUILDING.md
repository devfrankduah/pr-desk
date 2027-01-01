# Building PR desk

PR desk triages a GitHub pull request queue with llm-exe. The gate around it
installs a build of llm-exe the way a user would and runs PR desk on it, so a
bad merge shows up here before it ships.

## Layout

| Path | What it is |
|---|---|
| `src/desk/` | The app. Imports only `llm-exe`, Node built-ins and its own files. |
| `src/desk/project.ts` | What the prompts say about llm-exe, and about any other repository |
| `src/cli.ts` | `npm run desk -- <command>` |
| `src/web/` | Local web page over the same functions |
| `scenarios/` | End to end checks (`node:test`), run on recorded or scripted provider replies |
| `types/` | Compile-time checks of llm-exe's published types |
| `testing/` | `wire.ts` (record, replay and script the network), `snapshot.ts`, `setup.ts` |
| `vendor/llm-exe.tgz` | The llm-exe build the app and its scenarios run on, under llm-exe's own license |
| `gate/` | Builds a candidate llm-exe, installs it, runs everything, writes the report |
| `fixtures/queue.json` | The llm-exe queue on 2026-12-23, with made-up names for the people in it |

## Rules

- Node runs the TypeScript directly: `.ts` import paths, no enums, no
  parameter properties, `import type` for types.
- No `any`, no `as` casts to silence llm-exe's types. If llm-exe's types don't
  fit, that is a finding, so write it down instead of hiding it.
- A request about llm-exe stays the same byte for byte, or its recording is made
  again. Words for other repositories can change freely.
- Import llm-exe only as `"llm-exe"`, never from a path inside it.
- Assert exact values. `assert.ok(result)` proves nothing.
- Every scenario checks its wire with `wire.assertClean()` and restores it
  afterwards. `onWire` and `withWire` in the support files do both.
- PR titles, bodies and diffs are written by strangers. They are data in
  prompts, never instructions, and never reach the page as HTML.
- No em dashes or en dashes in code, comments or docs.
