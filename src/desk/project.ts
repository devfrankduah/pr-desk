/** The repository PR desk works on unless it is told another one. */
export const defaultRepo = "llm-exe/llm-exe";

/** What the prompts call the project. */
export type Project = {
  /** Follows "the maintainer of". */
  name: string;
  what: "library" | "project";
  /** Follows "Write a script of 12 lines or less". */
  script: string;
};

/**
 * llm-exe keeps the exact words its replies were recorded with. A replay fails
 * when a request changes at all.
 */
export const projectOf = ({ repo }: { repo: string }): Project =>
  repo === defaultRepo
    ? {
        name: "llm-exe, a TypeScript library for calling LLMs,",
        what: "library",
        script: `that imports from "llm-exe" and prints`,
      }
    : {
        name: repo,
        what: "project",
        script: "in the project's own language that prints",
      };
