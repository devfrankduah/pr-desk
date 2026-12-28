import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { npmDownload } from "./candidate.ts";
import { cacheDir, root, run, sandboxProblem } from "./process.ts";
import type { Box } from "./process.ts";

// Every "it can't" below is also tried outside the box, where it has to work.
// Otherwise a typo in a path would look like a working sandbox.

const problem = sandboxProblem();
// CI exists to run strangers' code, so there a missing sandbox is a failure.
const skip = problem !== null && !process.env.CI ? `This machine has no sandbox: ${problem}` : false;

let own = "";
let home = "";
let outside = "";
let secret = "";

before(async () => {
  await mkdir(cacheDir, { recursive: true });
  own = await mkdtemp(join(cacheDir, "sandbox-test-"));
  home = await mkdtemp(join(homedir(), ".pr-desk-sandbox-test-"));
  outside = await mkdtemp(join(tmpdir(), "pr-desk-sandbox-test-"));
  secret = join(home, "credentials");
  await writeFile(secret, "fake-secret");
});

after(async () => {
  for (const folder of [own, home, outside]) await rm(folder, { recursive: true, force: true });
});

const node = (code: string, args: string[], untrusted?: Box) =>
  run("node", ["-e", code, ...args], { cwd: own, untrusted, timeoutMs: 20_000 });

const box = (): Box => ({ writes: [own] });

const readCode = `console.log(require("node:fs").readFileSync(process.argv[1], "utf8"))`;
const writeCode = `require("node:fs").appendFileSync(process.argv[1], "written")`;
const connectCode = `require("node:net").connect(Number(process.argv[1]), "127.0.0.1")
  .on("connect", () => { console.log("connected"); process.exit(0); })
  .on("error", (error) => { console.log(error.code); process.exit(1); })`;

test("this machine can box untrusted code", { skip }, () => {
  assert.equal(problem, null);
});

test("node runs, and writes where it is allowed to", { skip }, async () => {
  const file = join(own, "allowed.txt");
  const { ok, output } = await node(writeCode, [file], box());
  assert.equal(output, "");
  assert.equal(ok, true);
  assert.equal(await readFile(file, "utf8"), "written");
});

test("it has a home and a temp folder of its own, which don't stay behind", { skip }, async () => {
  const { output } = await node(
    `const { homedir, tmpdir } = require("node:os");
     require("node:fs").writeFileSync(tmpdir() + "/note", "");
     console.log(JSON.stringify([homedir(), tmpdir()]))`,
    [],
    box(),
  );
  const [boxHome, boxTemp] = JSON.parse(output) as [string, string];
  assert.equal(boxHome, boxTemp);
  assert.notEqual(boxHome, homedir());
  assert.equal(existsSync(boxTemp), false);
});

test("it can't read files in the home folder", { skip }, async () => {
  // GitHub's runner keeps the files that set later steps' environment there.
  const runnerFiles = [process.env.GITHUB_ENV, process.env.GITHUB_PATH].filter((file) => file !== undefined);
  for (const file of [secret, ...runnerFiles]) {
    assert.equal((await node(readCode, [file])).ok, true, `${file} should be readable outside`);
    const boxed = await node(readCode, [file], box());
    assert.equal(boxed.ok, false, `${file} was readable`);
    assert.doesNotMatch(boxed.output, /fake-secret/);
  }
});

test("it can't write outside its own folder", { skip }, async () => {
  for (const folder of [home, outside, cacheDir, root]) {
    const file = join(folder, "sandbox-test-stray.txt");
    try {
      assert.equal((await node(writeCode, [file])).ok, true, `${file} should be writable outside`);
      await rm(file);
      assert.equal((await node(writeCode, [file], box())).ok, false, `${file} was writable`);
      assert.equal(existsSync(file), false);
    } finally {
      await rm(file, { force: true });
    }
  }
});

test("it reaches the network only when the step asks for it", { skip }, async () => {
  const server = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const port = String(address.port);
  try {
    assert.equal((await node(connectCode, [port])).output, "connected\n");
    assert.equal((await node(connectCode, [port], { ...box(), network: true })).output, "connected\n");
    const boxed = await node(connectCode, [port], box());
    assert.equal(boxed.ok, false);
    assert.match(boxed.output, /^(EPERM|ECONNREFUSED|ENETUNREACH)\n$/);
  } finally {
    server.close();
  }
});

test("a step with the network still can't read the home folder or write outside", { skip }, async () => {
  const withNetwork: Box = { ...box(), network: true };
  assert.equal((await node(readCode, [secret], withNetwork)).ok, false);
  assert.equal((await node(writeCode, [secret], withNetwork)).ok, false);
  assert.equal(await readFile(secret, "utf8"), "fake-secret");
});

test("no secret in the gate's environment gets in", { skip }, async () => {
  process.env.SANDBOX_TEST_TOKEN = "fake-secret";
  try {
    const { ok, output } = await node(`console.log(JSON.stringify(process.env))`, [], box());
    assert.equal(ok, true);
    assert.doesNotMatch(output, /fake-secret/);
  } finally {
    delete process.env.SANDBOX_TEST_TOKEN;
  }
});

// The clipboard goes through the same system services that `open` uses to start
// a program outside the box.
test("it can't reach macOS system services", { skip: skip || process.platform !== "darwin" }, async () => {
  assert.equal((await run("pbpaste", [], { cwd: own })).ok, true);
  assert.equal((await run("pbpaste", [], { cwd: own, untrusted: box() })).ok, false);
});

test("it can't stop programs outside the box", { skip }, async () => {
  const { ok } = await node(`process.kill(Number(process.argv[1]), 0)`, [String(process.pid)], box());
  assert.equal(ok, false);
});

// macOS has nothing like this. A program left behind there stays boxed, but it
// can go on writing to the folders its step was given.
test("nothing it started goes on after it ends", { skip: skip || process.platform !== "linux" }, async () => {
  const file = join(own, "late.txt");
  const late = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(file)}, ""), 700)`;
  const startLate = `require("node:child_process").spawn("node", ["-e", process.argv[1]], { detached: true, stdio: "ignore" }).unref()`;
  await node(startLate, [late]);
  await delay(1500);
  assert.equal(existsSync(file), true, "it should go on outside the box");
  await rm(file);
  assert.equal((await node(startLate, [late], box())).ok, true);
  await delay(1500);
  assert.equal(existsSync(file), false);
});

/** A checkout that npm accepts, with one dependency that git has to fetch. */
async function checkout(name: string, dependencies: Record<string, string>): Promise<string> {
  const folder = join(own, name);
  await mkdir(folder);
  const main = { name, version: "1.0.0", dependencies };
  const fetched = Object.entries(dependencies).map(([dependency, url]) => [
    `node_modules/${dependency}`,
    { version: "1.0.0", resolved: `${url}#${"0".repeat(40)}` },
  ]);
  await writeFile(join(folder, "package.json"), JSON.stringify(main));
  await writeFile(
    join(folder, "package-lock.json"),
    JSON.stringify({ name, version: "1.0.0", lockfileVersion: 3, packages: { "": main, ...Object.fromEntries(fetched) } }),
  );
  return folder;
}

test("npm ci can't empty a folder that a committed node_modules link points to", { skip }, async () => {
  const folder = await checkout("linked", {});
  const link = join(folder, "node_modules");
  const [command, args, options] = npmDownload(folder, ["ci"], "npm-source");

  await writeFile(join(outside, "note.txt"), "");
  await symlink(outside, link);
  await run(command, args, { ...options, untrusted: undefined });
  assert.equal(existsSync(join(outside, "note.txt")), false, "npm should empty it outside the box");

  await rm(link, { force: true });
  await symlink(home, link);
  await run(command, args, options);
  assert.equal(await readFile(secret, "utf8"), "fake-secret");
});

test("npm doesn't run a program that a candidate's .npmrc names", { skip }, async () => {
  const folder = await checkout("npmrc", { fetched: "git+https://localhost:1/fetched.git" });
  const program = join(folder, "program.sh");
  const ran = join(folder, "ran");
  await writeFile(program, `#!/bin/sh\ntouch ${JSON.stringify(ran)}\nexit 1\n`, { mode: 0o755 });
  await writeFile(join(folder, ".npmrc"), `git=${program}\n`);

  const [command, args, options] = npmDownload(folder, ["ci"], "npm-source");
  const withoutTheFlag = args.filter((arg) => !arg.startsWith("--git="));
  await run(command, withoutTheFlag, options);
  assert.equal(existsSync(ran), true, "npm should run it when the setting is left alone");
  await rm(ran);

  assert.equal((await run(command, args, options)).ok, false);
  assert.equal(existsSync(ran), false);
});
