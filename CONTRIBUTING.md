# Contributing to PR desk

## Set up

You need Node 22.18 or newer. Nothing here needs a key unless you record a reply.

```bash
npm ci
npm run typecheck
npm test
```

`npm test` runs every scenario on saved or scripted replies and calls no
provider. To run one file:

```bash
node --import ./testing/setup.ts --test scenarios/desk/plan.test.ts
```

[BUILDING.md](BUILDING.md) has the layout and the code rules. Read it before your
first change.

## Before you open a pull request

- `npm run typecheck` and `npm test` pass.
- If you changed anything in `gate/`, `node --test 'gate/*.test.ts'` passes and
  `npm run gate` still reports `development` as safe.
- Each commit makes one change and includes its scenarios.
- No key is in any file. Keep yours in your shell or in `.env`, which git ignores.
  If one ever reaches a commit, revoke it first and clean up second.

## Add a scenario

Put it in `scenarios/desk/` if it is about the app, or in `scenarios/surface/` if
it is about one feature of llm-exe. A scenario is a `node:test` test that uses
llm-exe the way an app would, on replies you write by hand. This one would go in
`scenarios/desk/`:

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseModel } from "../../src/desk/models.ts";
import { scripted } from "../../testing/wire.ts";
import { onWire, says } from "./support.ts";

test("returns the text of a reply", () =>
  onWire(scripted([says("Hello")]), async ({ calls }) => {
    const { llm } = chooseModel("openai");
    const reply = await llm.call([{ role: "user", content: "Hi" }]);
    assert.equal(reply.getResultText(), "Hello");
    assert.equal(calls.length, 1);
  }));
```

`onWire` fails the scenario if a reply is left over or an extra call is made.
`scenarios/desk/support.ts` has replies in the shape of each provider, and
`scenarios/surface/_support.ts` does the same job for the other folder. Assert
exact values, including the request when that is what could break.

## Mark a known llm-exe bug

When llm-exe does the wrong thing today, assert what its docs promise and say in
`todo` what happens instead:

```ts
test(
  "a provider that can't be reached counts as unavailable",
  { todo: "it is reported as llm.provider_http_error, though no HTTP response arrived" },
  () => { /* assert the documented behavior */ },
);
```

The scenario runs and is allowed to fail. When a build of llm-exe fixes the bug,
the gate says the scenario passes now, and you remove the mark. Open an issue on
[llm-exe](https://github.com/llm-exe/llm-exe/issues) for the bug as well. If it
is a security problem, follow [SECURITY.md](SECURITY.md) and leave it out of the
scenarios until it is fixed.

## Record a real reply

Write replies by hand when you can. Record one when the exact wire format
matters, or when a request in `scenarios/desk/recorded.test.ts` changed on
purpose:

```bash
npm run record -- --test-name-pattern="reads a screenshot" scenarios/desk/recorded.test.ts
```

This calls real providers and costs money, usually less than a cent for one
scenario. It uses the same keys as the desk, and a scenario saves nothing when a
key it needs is missing. Recording stops after 20 calls unless you set
`DESK_RECORD_LIMIT`; all of `recorded.test.ts` takes 31.

Afterwards the recorder deletes any fixture that contains one of your keys. Read
the diff of `fixtures/` yourself before you commit it.
