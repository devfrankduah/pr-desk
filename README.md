# PR desk

PR desk helps a maintainer get through a GitHub pull request queue. It
summarizes each change, scores the risk, finds pull requests that do the same
job, answers questions like "what breaks if I merge this?" and puts the queue in
a merge order. It works on any public repository and starts with
[llm-exe](https://github.com/llm-exe/llm-exe), the library it is built on.

The repository also holds a gate for llm-exe itself. It packs a candidate build
of the library, installs it here the way anyone else would, and runs PR desk on
it before the merge. If you don't maintain llm-exe, you only need the desk.

## Try it for free

You need Node 22.18 or newer. In a clone of this repository:

```bash
npm ci
npm run desk -- queue     # 24 llm-exe pull requests, saved on 2026-12-23
npm run web               # the same queue in merge order, on http://localhost:4170
```

The names of people in the saved queue are made up. The rest of it is real.

Neither command needs a key. The merge order comes from fixed rules about
reviews, CI, drafts and conflicts, and no model is asked. `npm run web` mentions a
missing key when it starts, because the page's Review and Ask buttons do need one.

To see your own queue, install the [GitHub CLI](https://cli.github.com), run
`gh auth login`, and name the repository:

```bash
npm run desk -- queue --live --repo owner/name
npm run web -- --live --repo owner/name
```

The desk reads up to 100 open pull requests, newest first. When GitHub can't
answer for that many at once, it reads 50 and says so.

## Ask a model

These commands call a model provider and cost money:

```bash
npm run desk -- review 1062                          # one pull request in depth
npm run desk -- review                               # a short review of the next eight
npm run desk -- duplicates                           # pull requests that do the same job
npm run desk -- plan                                 # the merge order, explained
npm run desk -- ask "What breaks if I merge #1062?"
npm run desk -- message                              # a status message, from the plan
```

They work on the saved llm-exe queue. Add `--live --repo owner/name` to use your
own. Each command stops before a call that could take it past $0.05, and
`--budget` changes that. On the page the limit applies to each review and each
question. A full review of one pull request costs well under a cent with the
default model.

Results are saved in `data/`, separately for each repository. Repeat a command
with `--offline` to read them again without a call:

```bash
npm run desk -- plan --offline
npm run desk -- plan --offline --repo owner/name
```

`npm run desk -- --help` lists every option, including other providers and local
models.

The desk only reads from GitHub. It never merges, comments or pushes. Titles,
descriptions, file names and the start of each diff go to the provider you use.

### Keys

The default model is OpenAI's, so set `OPENAI_API_KEY`. You can set it in your
shell, or copy `.env.example` to `.env` and put it there. Git ignores `.env`.
Without that file Node prints ".env not found. Continuing without it.", which is
fine.

To keep the key in a password manager instead, set `DESK_KEY_COMMAND` to a
command that prints it. The command runs in a shell with the name of the
variable in `KEY_NAME`, and only when that variable isn't set already:

```bash
export DESK_KEY_COMMAND='pass show "api-keys/$KEY_NAME"'
```

The desk never prints a key or anything that command says.

## Check a build of llm-exe

The gate only checks llm-exe. It fetches the library from GitHub, merges the pull
request you name into `development`, and builds the result.

```bash
npm run gate                  # development
npm run gate -- 1062          # a pull request merged into development
npm run gate -- 1060+1062     # both merged together, in that order
npm run gate -- v3.0.7        # any tag, branch or commit
npm run report                # reports/report.html, once development has been checked
```

| Stage | What fails it |
|---|---|
| Build and install | Conflicts with development, or a build, pack or install error |
| Package | Stray files, a missing dependency, `import` and `require` differing, a command that prints the wrong version, types broken for a module setting or an older project |
| Types | PR desk no longer compiles against the published types |
| Public API | A public name disappeared, or nothing here uses an accepted one |
| llm-exe's own tests | Any of them |
| PR desk, end to end | The app's answer or a request it sends changed |
| Every feature, end to end | Any provider, parser, prompt, executor, state, embedding or error behavior changed |
| Coverage | Less than 92% of llm-exe's lines ran. On a pull request this only warns, because new code isn't used here yet |
| What this changes | Nothing, it only warns. It runs the types and scenarios on `development` too and counts what the pull request fixed or broke. When library code changed and no result did, nothing here covers that change |

The gate makes no paid calls. Real provider replies were recorded once into
`fixtures/cassettes` and are replayed. Replies that can't be recorded on demand,
like a rate limit or a broken tool call, are written by hand.

A pull request's code runs in a sandbox: `sandbox-exec` on macOS,
[bubblewrap](https://github.com/containers/bubblewrap) on Linux. While it runs it
has no network, can't read your home folder, finds no secrets in its environment,
and writes only to its own folder in `.cache`. The sandbox can't tell when code
is written to fool the checks, so read a stranger's diff too.

On Linux, install the `bubblewrap` package. Ubuntu may still block it, and
`.github/actions/setup` has the setting that allows it. To see whether yours
works, run `node --test gate/sandbox.test.ts`. Without a working sandbox, pull
requests from forks are refused and everything else runs unprotected.

### Run the gate in CI

The Gate workflow runs the same checks on GitHub. Start it from the Actions tab,
or with:

```bash
gh workflow run gate.yml -f refs="1062 1060+1062" -f quick=true
```

The result is in the run's summary, with the full reports attached for 14 days.
The "Bugs put back" workflow does this for `npm run bugs`, described next. Both
use Actions minutes, so they run only when someone starts them. Types, scenarios
and the sandbox test run on every pull request.

## Prove the gate notices

```bash
npm run bugs                  # every fix merged since June 2026, about 4 minutes
npm run bugs -- --part 1/6    # a sixth of them, added to the same report
npm run bugs -- --only 1020   # one of them
```

This undoes past llm-exe fixes on today's code, one at a time, and checks that
something here fails. llm-exe's own tests are left out, because each fix shipped
with a test for it. The list of fixes comes from the GitHub CLI, so run
`gh auth login` first.

The first run caught 32 of the 46 bugs that could be put back. Checks were then
added for the kinds of bug it missed, and it now catches 45. Only the first run
was blind. `gate/first-pass.json` keeps it.

## When llm-exe changes

- **To move the desk itself to a newer build:** run the gate, copy that build's
  `llm-exe.tgz` from `.cache/candidates` over `vendor/llm-exe.tgz`, and run
  `npm install ./vendor/llm-exe.tgz`.
- **New public name:** the gate warns. Use it in a scenario, then run
  `npm run gate -- accept`.
- **A request changed on purpose:** record that scenario again, as described in
  [CONTRIBUTING.md](CONTRIBUTING.md#record-a-real-reply).
- **A known bug got fixed:** the gate says which mark to remove.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the checks to run and how to add
a scenario. [SECURITY.md](SECURITY.md) says how to report a problem in private,
and what to know before the gate runs someone else's code. PR desk is under the
[MIT license](LICENSE). `vendor/llm-exe.tgz` is a build of llm-exe, which has its
own MIT license inside the package.
