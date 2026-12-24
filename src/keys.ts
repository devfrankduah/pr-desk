// Loaded with --import, because llm-exe reads keys from the environment when
// it is first imported. Fetches only what is missing and never prints it.
import { execFileSync } from "node:child_process";

const profile = process.env.DESK_AWS_PROFILE ?? "default";
const secretPath = process.env.DESK_SECRET_PATH ?? "/pr-desk-keys";
const free = ["--offline", "--help", "-h"].some((flag) => process.argv.includes(flag));

if (!free && !process.env.OPENAI_API_KEY) {
  try {
    process.env.OPENAI_API_KEY = execFileSync(
      "aws",
      ["ssm", "get-parameter", "--name", `${secretPath}/OPENAI_API_KEY`, "--with-decryption", "--query", "Parameter.Value", "--output", "text", "--profile", profile, "--region", "us-west-2"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    console.error(
      `No OPENAI_API_KEY, and AWS didn't give one. Sign in with: aws sso login --profile ${profile}`,
    );
  }
}
