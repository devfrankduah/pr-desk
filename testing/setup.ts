// Loaded with --import before any scenario. llm-exe reads provider keys from
// the environment when it is first imported, so they have to exist by then.
import { blockNetwork, wireMode } from "./wire.ts";

const placeholderEnv: Record<string, string> = {
  OPENAI_API_KEY: "sk-replay-openai-000000000000",
  ANTHROPIC_API_KEY: "sk-ant-replay-000000000000",
  GEMINI_API_KEY: "AIzaReplay00000000000000000000",
  XAI_API_KEY: "xai-replay-000000000000",
  DEEPSEEK_API_KEY: "sk-replay-deepseek-000000000000",
  AWS_REGION: "us-west-2",
  AWS_ACCESS_KEY_ID: "AKIAREPLAY0000000000",
  AWS_SECRET_ACCESS_KEY: "replay-secret-000000000000",
};

if (wireMode === "replay") {
  // Overwrite rather than default: a real key in the shell must never be
  // reachable from an offline run.
  Object.assign(process.env, placeholderEnv);
  delete process.env.AWS_PROFILE;
  delete process.env.AWS_SESSION_TOKEN;
  delete process.env.OLLAMA_ENDPOINT;
}

blockNetwork();
