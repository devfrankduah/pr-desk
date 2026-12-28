# PR desk

PR desk works through a GitHub pull request queue: it summarizes each change,
scores the risk, finds pull requests doing the same job, answers "what breaks
if I merge this?" and puts the queue in a merge order. It is built on
[llm-exe](https://github.com/llm-exe/llm-exe) and points at llm-exe's own queue.

That makes it a good test of llm-exe. The gate packs a candidate build, installs
it here the way anyone else would, and runs PR desk on it before the merge.

## Use the desk

```bash
npm run web                                  # http://localhost:4170
npm run desk -- queue
npm run desk -- review 1062
npm run desk -- ask "What breaks if I merge #1062?"
npm run desk -- plan --offline               # saved results, no calls, no cost
```

Reviews call OpenAI. The key comes from `OPENAI_API_KEY`, in the shell or in
`.env`, or from the command in `DESK_KEY_COMMAND`. Each run stops before it spends $0.05. Add `--live` to read the queue
from GitHub instead of the saved copy.

## Check a build of llm-exe

```bash
npm run gate                  # development
npm run gate -- 1062          # a pull request merged into development
npm run gate -- 1060+1062     # both merged together, in that order
npm run gate -- v3.0.7        # any tag, branch or commit
npm run report                # reports/report.html
```

| Stage | What fails it |
|---|---|
| Build and install | Conflicts with development, or a build, pack or install error |
| Package | Stray files, a missing dependency, `import` and `require` differing, types broken for a module setting or an older project |
| Types | PR desk no longer compiles against the published types |
| Public API | A public name disappeared, or nothing here uses an accepted one |
| llm-exe's own tests | Any of them |
| PR desk, end to end | The app's answer or a request it sends changed |
| Every feature, end to end | Any provider, parser, prompt, executor, state, embedding or error behavior changed |
| Coverage | Less than 92% of llm-exe's lines ran. On a pull request this only warns, because new code isn't used here yet |

The gate makes no paid calls. Real provider replies were recorded once into
`fixtures/cassettes` and are replayed. Replies that can't be recorded on demand,
like a rate limit or a broken tool call, are written by hand.

A pull request's code runs in a macOS sandbox with no network, no access to
credential folders and no secrets in its environment. Pull requests from forks
are refused on a machine that can't do that.

## Prove the gate notices

```bash
npm run bugs                  # every fix merged since June, about 4 minutes
npm run bugs -- --part 1/6    # a sixth of them, added to the same report
npm run bugs -- --only 1020   # one of them
```

This undoes past llm-exe fixes on today's code, one at a time, and checks that
something here fails. llm-exe's own tests are left out, because each fix shipped
with a test for it.

The first run caught 32 of the 46 bugs that could be put back. Checks were then
added for the kinds of bug it missed, and it now catches 45. Only the first run
was blind. `gate/first-pass.json` keeps it.

## When llm-exe changes

- **To move the desk itself to a newer build:** run the gate, copy that build's
  `llm-exe.tgz` from `.cache/candidates` over `vendor/llm-exe.tgz`, and run
  `npm install ./vendor/llm-exe.tgz`.
- **New public name:** the gate warns. Use it in a scenario, then run
  `npm run gate -- accept`.
- **A request changed on purpose:** record that scenario again with
  `npm run record -- scenarios/desk/recorded.test.ts`. It costs about a cent, stops
  after `DESK_RECORD_LIMIT` calls, and deletes any file that contains a key.
- **A known bug got fixed:** the gate says which mark to remove.
