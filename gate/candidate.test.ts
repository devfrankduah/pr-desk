import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isFromFork } from "./candidate.ts";
import { mustRun } from "./process.ts";

test("a commit that only a pull request holds counts as a fork's", async () => {
  const repository = await mkdtemp(join(tmpdir(), "pr-desk-fork-"));
  const git = (...args: string[]) =>
    mustRun("git", ["-c", "user.name=test", "-c", "user.email=test@localhost", ...args], { cwd: repository });
  const commit = async (message: string) => {
    await git("commit", "-q", "--allow-empty", "-m", message);
    return (await git("rev-parse", "HEAD")).trim();
  };
  try {
    await git("init", "-q", "-b", "development");
    const older = await commit("older");
    const newest = await commit("newest");
    await git("checkout", "-q", "--detach");
    const released = await commit("released");
    await git("tag", "v1.0.0");
    const forked = await commit("forked");
    await git("update-ref", "refs/pull/7/head", forked);

    assert.equal(await isFromFork(older, repository), false);
    assert.equal(await isFromFork(newest, repository), false);
    assert.equal(await isFromFork(released, repository), false);
    assert.equal(await isFromFork(forked, repository), true);
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
});
