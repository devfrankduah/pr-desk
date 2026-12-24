import assert from "node:assert/strict";
import { test } from "node:test";
import { scripted } from "../../testing/wire.ts";
import type { WireCall, WireReply } from "../../testing/wire.ts";
import { chooseModel, providers } from "../../src/desk/models.ts";
import type { Provider } from "../../src/desk/models.ts";
import { askPanel } from "../../src/desk/panel.ts";
import {
  anthropicReply,
  deskFor,
  errorReply,
  geminiReply,
  journal,
  ollamaReply,
  onWire,
  pullRequest,
  queueOf,
  reviewSystem,
  says,
  smallEvidence,
  times,
} from "./support.ts";

const vote = (verdict: string, reason = "Small and tested.") =>
  JSON.stringify({ verdict, reason });

/** Wraps an answer the way the called provider would. */
function replyFor(call: WireCall, text: string): WireReply {
  if (call.url.includes("anthropic")) return anthropicReply([{ type: "text", text }]);
  if (call.url.includes("googleapis")) return geminiReply(text);
  if (call.url.endsWith("/api/chat")) return ollamaReply([text.slice(0, 9), text.slice(9)]);
  return says(text);
}

const hosts: Record<Provider, string> = {
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  google: "googleapis.com",
  xai: "api.x.ai",
  deepseek: "api.deepseek.com",
  ollama: "11434/api/chat",
  local: "11434/v1/",
};
const providerOf = (call: WireCall) =>
  providers.find((provider) => call.url.includes(hosts[provider]));

const poll = (members: Provider[]) => {
  const desk = deskFor(queueOf([pullRequest()]));
  return askPanel(
    desk,
    members.map((member) => chooseModel(member, { maxDelay: 0 })),
    pullRequest(),
  ).then((result) => ({ result, desk }));
};

const question = `Should this be merged as it is? Reply with JSON only, filled in like this:
{
  "verdict": "merge or hold",
  "reason": "one short sentence"
}`;
const chat = [
  { role: "system", content: reviewSystem() },
  { role: "user", content: smallEvidence },
  { role: "user", content: question },
];
const schema = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["merge", "hold"], description: "merge or hold" },
    reason: { type: "string", description: "one short sentence" },
  },
  required: ["verdict", "reason"],
  additionalProperties: false,
};
const jsonSchema = {
  response_format: { type: "json_schema", json_schema: { name: "output", strict: false, schema } },
};

test("asks all seven providers the same question, each in its own format", () =>
  onWire(
    scripted(times(7, (call: WireCall) => replyFor(call, vote("merge")))),
    async ({ calls }) => {
      const { result } = await poll([...providers]);
      assert.deepEqual(result, {
        votes: providers.map((provider) => ({
          provider,
          model: chooseModel(provider).model,
          verdict: "merge",
          reason: "Small and tested.",
        })),
        absent: [],
        outcome: { verdict: "merge", agreement: 1 },
      });
      assert.deepEqual(
        Object.fromEntries(calls.map((call) => [providerOf(call), call.body])),
        {
          openai: {
            model: "gpt-6-luna",
            messages: chat,
            max_completion_tokens: 300,
            reasoning_effort: "none",
            ...jsonSchema,
          },
          anthropic: {
            model: "claude-haiku-5-5",
            system: reviewSystem(),
            messages: chat.slice(1),
            max_tokens: 300,
            thinking: { type: "disabled" },
          },
          google: {
            model: "gemini-3.5-flash-lite",
            system_instruction: { parts: [{ text: reviewSystem() }] },
            contents: [{ role: "user", parts: [{ text: smallEvidence }, { text: question }] }],
            generationConfig: { maxOutputTokens: 300 },
          },
          xai: {
            model: "grok-4.3",
            messages: chat,
            max_tokens: 300,
            reasoning_effort: "minimal",
            ...jsonSchema,
          },
          deepseek: {
            model: "deepseek-flash",
            messages: chat,
            max_tokens: 300,
            thinking: { type: "disabled" },
            response_format: { type: "json_object" },
          },
          // Scripted because loading a local model takes more memory than the
          // machine these run on can spare.
          ollama: { model: "llama3.2:3b", messages: chat, options: { num_predict: 300 } },
          local: { model: "llama3.2:3b", messages: chat, max_tokens: 300, ...jsonSchema },
        },
      );
    },
  ));

test("counts the votes that arrived when one provider is down", () =>
  onWire(
    // Google is tried twice, so there are four requests for three members.
    scripted(
      times(4, (call: WireCall) =>
        providerOf(call) === "google"
          ? errorReply(503, "The model is overloaded")
          : replyFor(call, vote(providerOf(call) === "openai" ? "merge" : "hold")),
      ),
    ),
    async () => {
      const { result, desk } = await poll(["openai", "google", "anthropic"]);
      assert.deepEqual(result, {
        votes: [
          { provider: "openai", model: "gpt-6-luna", verdict: "merge", reason: "Small and tested." },
          { provider: "anthropic", model: "claude-haiku-5-5", verdict: "hold", reason: "Small and tested." },
        ],
        absent: [
          {
            provider: "google",
            model: "gemini-3.5-flash-lite",
            failure: {
              code: "llm.provider_unavailable",
              summary: "Could not reach google.chat",
              advice: "It answered with status 503.",
              tryAgain: true,
            },
          },
        ],
        // A tie is not a reason to merge.
        outcome: { verdict: "hold", agreement: 0.5 },
      });
      assert.deepEqual(
        journal(desk)
          .map(({ step, outcome, errorCode }) => [step, outcome, errorCode])
          .sort(),
        [
          ["panel-anthropic", "ok", null],
          ["panel-google", "failed", "llm.provider_unavailable"],
          ["panel-openai", "ok", null],
        ],
      );
    },
  ));

test("has no outcome when nobody votes", () =>
  onWire(
    scripted(times(2, () => errorReply(401, "No such key"))),
    async () => {
      const { result } = await poll(["openai", "xai"]);
      assert.deepEqual(result.votes, []);
      assert.equal(result.outcome, null);
      assert.deepEqual(
        result.absent.map(({ provider, failure }) => [provider, failure.code]),
        [
          ["openai", "llm.provider_auth_failed"],
          ["xai", "llm.provider_auth_failed"],
        ],
      );
    },
  ));

for (const [name, text] of [
  ["a sentence around it", `Sure! Here it is: ${vote("merge")} Hope that helps.`],
  ["a fence and a preamble", `My verdict:\n\n\`\`\`json\n${vote("merge")}\n\`\`\``],
  ["braces inside a string", vote("merge", "Adds {x} and \\\"}\\\".").replace(/\\\\\\"/g, '\\"')],
] as const) {
  test(`finds a vote with ${name}`, () =>
    onWire(scripted([says(text)]), async () => {
      const { result } = await poll(["deepseek"]);
      assert.deepEqual(result.absent, []);
      assert.equal(result.votes[0]?.verdict, "merge");
    }));
}

for (const [name, text, code] of [
  ["a verdict nobody offered", vote("maybe"), "parser.schema_validation_failed"],
  ["no reason", JSON.stringify({ verdict: "merge" }), "parser.schema_validation_failed"],
  ["no JSON at all", "I would merge it.", "parser.parse_failed"],
  ["nothing", "", "parser.parse_failed"],
] as const) {
  test(`doesn't count a vote with ${name}`, () =>
    onWire(scripted([says(text)]), async () => {
      const { result } = await poll(["xai"]);
      assert.deepEqual(result.votes, []);
      assert.equal(result.absent[0]?.failure.code, code);
    }));
}
