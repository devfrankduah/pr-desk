import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GateReport } from "./gate.ts";
import { root } from "./process.ts";
import { fixedMark } from "./stages.ts";

export type BugReport = {
  summary: { ranAt: string; llmExe: string; fixes: number; testable: number; caught: number; caughtByApp: number; overlaps: number; noBuild: number };
  results: { number: number; title: string; mergedAt: string; outcome: string; catches: { by: string; check: string; detail: string }[] }[];
};

type FirstPass = { ranAt: string; caught: number[]; missed: number[] };

const folder = join(root, "reports");
const read = <T>(file: string): T => JSON.parse(readFileSync(join(folder, file), "utf8")) as T;

/** PR titles and error text come from other people, so all of it is escaped. */
const text = (value: unknown) =>
  String(value).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const pull = (number: number) =>
  `<a href="https://github.com/llm-exe/llm-exe/pull/${number}">#${number}</a>`;

const layerNames: Record<string, string> = {
  types: "Type check",
  app: "PR desk app",
  contract: "Feature check",
};

function bugSection(bugs: BugReport, first: FirstPass): string {
  const counted = bugs.results
    .filter(({ outcome }) => outcome === "caught" || outcome === "missed")
    .sort((a, b) => a.number - b.number);
  const { summary } = bugs;
  const state = (number: number, outcome: string) =>
    outcome === "missed" ? "missed" : first.missed.includes(number) ? "later" : "caught";
  const said = { caught: "Caught on the first run", later: "Caught after a new check", missed: "Missed" };
  const cells = counted
    .map(({ number, title, outcome }) => {
      const now = state(number, outcome);
      return `<a class="cell ${now}" href="#bug-${number}" title="#${number} ${text(title)}. ${said[now]}"><span class="sr">#${number}: ${said[now]}</span></a>`;
    })
    .join("");
  const key = (["caught", "later", "missed"] as const)
    .map((now) => `<li><i class="cell ${now}"></i>${said[now]}: ${counted.filter(({ number, outcome }) => state(number, outcome) === now).length}</li>`)
    .join("");
  const rows = counted
    .map(({ number, title, outcome, catches }) => {
      const first = catches.find(({ by }) => by === "app") ?? catches[0];
      const how = first
        ? `<strong>${text(layerNames[first.by] ?? first.by)}</strong> ${text(first.check)}${catches.length > 1 ? ` <span class="quiet">and ${catches.length - 1} more</span>` : ""}`
        : `<strong class="bad">Missed</strong>`;
      return `<tr id="bug-${number}"><td>${pull(number)}</td><td>${text(title.replace(/^fix(\([^)]*\))?:\s*/, ""))}</td><td>${how}</td></tr>`;
    })
    .join("");
  return `<section>
<h2>Old bugs, put back on purpose</h2>
<p>Each square is a bug llm-exe shipped and later fixed. The fix was undone on today's code, then PR desk ran on that build. llm-exe's own tests were not used.</p>
<p class="score"><b>${first.caught.length}</b> of ${first.caught.length + first.missed.length} caught on the first run</p>
<div class="grid">${cells}</div>
<ul class="key">${key}</ul>
<p>Checks were then added for the kinds of bug it missed, and the same run now catches ${summary.caught}. Only the first run was blind, so that is the number to judge it by.</p>
<p class="quiet">${summary.caughtByApp} of them broke the app itself. Of ${summary.fixes} fixes merged since June 2026, ${summary.overlaps} overlap with later work${summary.noBuild > 0 ? ` and ${summary.noBuild} did not build once undone` : ""}, so they were not counted.</p>
<details><summary>Every bug and what caught it</summary><div class="scroll"><table><thead><tr><th>Fix</th><th>Bug</th><th>Caught by</th></tr></thead><tbody>${rows}</tbody></table></div></details>
</section>`;
}

function gateSection(report: GateReport): string {
  const stages = report.stages
    .map((stage) => {
      const notable = stage.checks.filter(({ status }) => status !== "pass");
      const list = notable
        .map(({ name, status, detail }) => `<li class="${status}"><b>${text(name)}</b>${detail ? `<span>${text(detail.slice(0, 400))}</span>` : ""}</li>`)
        .join("");
      return `<li class="stage"><span class="mark ${stage.status}">${{ pass: "Pass", fail: "Fail", warn: "Known", skip: "Skipped" }[stage.status]}</span><div><h3>${text(stage.title)}</h3><p>${text(stage.summary)}</p>${list ? `<ul class="notes">${list}</ul>` : ""}</div><span class="quiet">${(stage.ms / 1000).toFixed(1)}s</span></li>`;
    })
    .join("");
  return `<ol class="stages">${stages}</ol>`;
}

/** Pull requests that pass alone can still break each other. */
function togetherNote(together: GateReport | undefined): string {
  if (!together) return "";
  const numbers = together.ref.split("+").map(Number);
  const fixed = together.stages.flatMap(({ checks }) => checks).filter(({ detail }) => detail?.startsWith(fixedMark)).length;
  const own = together.stages.find(({ id }) => id === "own");
  return `<p><span class="mark ${together.verdict === "safe" ? "pass" : "fail"}">${together.verdict === "safe" ? "Safe" : "Blocked"}</span> ${numbers.length} of them merged together: ${numbers.map(pull).join(", ")}.${fixed > 0 ? ` Together they fix ${fixed} known bugs.` : ""}${own ? ` llm-exe's own tests on that merge: ${text(own.summary)}.` : ""}</p>`;
}

function queueSection(reports: GateReport[], together: GateReport | undefined): string {
  if (reports.length === 0) return "";
  const rows = reports
    .sort((a, b) => Number(a.ref) - Number(b.ref))
    .map((report) => {
      const checks = report.stages.flatMap((stage) => stage.checks);
      const problem = checks.find(({ status }) => status === "fail");
      const fixed = checks.filter(({ detail }) => detail?.startsWith(fixedMark)).map(({ name }) => name.replace(/^.*?: /, ""));
      const added = checks.filter(({ detail }) => detail?.startsWith("New. ")).length;
      const notes = [
        ...fixed.map((name) => `Fixes a known bug: ${name}`),
        ...(added > 0 ? [`Adds ${added} public name${added === 1 ? "" : "s"} the desk doesn't use yet`] : []),
      ];
      const story = problem
        ? [problem.name, (problem.detail ?? "").slice(0, 220)]
        : ["Everything passed"];
      const [first = "", ...rest] = [...story, ...notes].filter(Boolean);
      return `<tr><td>${pull(Number(report.ref))}</td><td><span class="mark ${report.verdict === "safe" ? "pass" : "fail"}">${report.verdict === "safe" ? "Safe" : "Blocked"}</span></td><td>${text(first)}${rest.map((line) => `<span class="quiet block">${text(line)}</span>`).join("")}</td></tr>`;
    })
    .join("");
  return `<section><h2>Open pull requests</h2><p>Each one merged into development, built, installed and run.</p>${togetherNote(together)}<div class="scroll"><table><thead><tr><th>PR</th><th>Result</th><th>What happened</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

const style = `
:root{--ink:#17211c;--soft:#5b6a62;--line:#d5ddd7;--page:#f6f8f5;--panel:#fff;--good:#14693f;--bad:#b8321c;--known:#8a5a00;--good-bg:#dcefe3;--bad-bg:#fbe3dd;--known-bg:#f8ecd0}
@media (prefers-color-scheme:dark){:root{--ink:#e6ede8;--soft:#9aaba1;--line:#2d3933;--page:#111714;--panel:#18201c;--good:#6fd39b;--bad:#ff9a83;--known:#e9bd62;--good-bg:#173726;--bad-bg:#451e15;--known-bg:#3b2d0e}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.55 "Avenir Next",Avenir,"Segoe UI",system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:56px 24px 96px}
h1{font-size:clamp(30px,5vw,46px);line-height:1.08;letter-spacing:-.025em;margin:0 0 14px;max-width:17ch;text-wrap:balance}
h2{font-size:23px;letter-spacing:-.012em;margin:0 0 6px}
h3{font-size:16px;margin:0}
p{margin:0 0 14px;max-width:66ch}
section{margin-top:64px}
a{color:inherit;text-underline-offset:3px}
a:focus-visible,summary:focus-visible{outline:3px solid var(--good);outline-offset:3px}
.quiet{color:var(--soft);font-size:14px}
.block{display:block}
.score{font-size:20px;margin:22px 0 14px}
.score b{font-size:64px;line-height:1;letter-spacing:-.04em;color:var(--good);margin-right:6px;font-variant-numeric:tabular-nums}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(38px,1fr));gap:6px;margin-bottom:18px}
.cell{aspect-ratio:1;border-radius:4px;display:block}
.cell.caught{background:var(--good)}
.cell.later{border:3px solid var(--good);background:var(--good-bg)}
.cell.missed{border:3px solid var(--bad)}
.key{list-style:none;padding:0;margin:0 0 18px;display:flex;flex-wrap:wrap;gap:8px 24px;font-size:15px}
.key li{display:flex;align-items:center;gap:8px}
.key .cell{width:18px;flex:none;border-width:2px}
.cell:hover{filter:brightness(1.18)}
.stages{list-style:none;margin:20px 0 0;padding:0;border-top:1px solid var(--line)}
.stage{display:grid;grid-template-columns:78px 1fr auto;gap:16px;padding:16px 0;border-bottom:1px solid var(--line);align-items:start}
.stage p{margin:2px 0 0;color:var(--soft)}
.mark{display:inline-block;font-size:13px;font-weight:600;padding:2px 10px;border-radius:4px;justify-self:start}
.mark.pass{background:var(--good-bg);color:var(--good)}.mark.fail{background:var(--bad-bg);color:var(--bad)}.mark.warn,.mark.skip{background:var(--known-bg);color:var(--known)}
.notes{margin:10px 0 0;padding:0;list-style:none}
.notes li{padding:6px 0;font-size:14.5px}.notes span{display:block;color:var(--soft);overflow-wrap:anywhere}
.bad{color:var(--bad)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;margin-top:14px;font-size:15px}
th{text-align:left;font-weight:600;color:var(--soft);font-size:14px}
th,td{padding:10px 14px 10px 0;border-bottom:1px solid var(--line);vertical-align:top}
tr:target td{background:var(--good-bg)}
summary{cursor:pointer;font-weight:600;margin-top:10px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media (max-width:560px){.stage{grid-template-columns:70px 1fr}.stage>.quiet{display:none}}
`;

export function writeReport(): string {
  const files = readdirSync(folder);
  const development = read<GateReport>("gate-development.json");
  const pulls = files.filter((file) => /^gate-\d+\.json$/.test(file)).map((file) => read<GateReport>(file));
  const together = files
    .filter((file) => /^gate-\d+(-\d+)+\.json$/.test(file))
    .map((file) => read<GateReport>(file))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  const bugs = existsSync(join(folder, "bugs.json")) ? read<BugReport>("bugs.json") : null;
  const first = JSON.parse(readFileSync(join(root, "gate/first-pass.json"), "utf8")) as FirstPass;
  // Coverage lists every source file, which is a table and not a set of checks.
  const checks = development.stages
    .map((stage) => (stage.id === "coverage" ? 1 : stage.checks.length))
    .reduce((sum, count) => sum + count, 0);
  const day = new Date(development.startedAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PR desk: llm-exe before it ships</title><style>${style}</style></head>
<body><main>
<h1>${development.verdict === "safe" ? "llm-exe works from the outside" : "llm-exe is broken from the outside"}</h1>
<p>PR desk is an app that triages the llm-exe pull request queue, and it is built on llm-exe. Before a merge, the candidate build is packed, installed and used here the way anyone else would use it.</p>
<p class="quiet">Development at ${text(development.sha)}, checked ${text(day)}. ${checks.toLocaleString("en-US")} checks in ${Math.round(development.ms / 1000)} seconds, offline, at no cost.</p>
${bugs ? bugSection(bugs, first) : ""}
<section><h2>What runs before a merge</h2>${gateSection(development)}</section>
${queueSection(pulls, together)}
</main></body></html>
`;
  const file = join(folder, "report.html");
  writeFileSync(file, html);
  return file;
}

if (import.meta.main) console.log(writeReport());
