import {
  BaseParser,
  createCustomParser,
  createParser,
  defineSchema,
} from "llm-exe";
import type {
  BooleanParserMatch,
  BooleanParserOptions,
  JsonParserMatch,
  JsonParserOptions,
  NumberParserMatch,
  NumberParserOptions,
  StringExtractMatch,
  StringExtractParserOptions,
} from "llm-exe";
import type { Equal, Expect, IsAny } from "./_assert.ts";

/** What parse() returns, which is also what an executor resolves to. */
type Parsed<P extends { parse: (...args: never[]) => unknown }> = ReturnType<
  P["parse"]
>;

// ------------------------------------------------------- parsers by name

const text = createParser("string");
const yes = createParser("boolean", { match: "extract" });
const count = createParser("number", { match: "exact" });
const list = createParser("listToArray");
const pairs = createParser("listToKeyValue", { keyTransform: "camelCase" });
const block = createParser("markdownCodeBlock");
const blocks = createParser("markdownCodeBlocks");
const template = createParser("replaceStringTemplate");
const label = createParser("stringExtract", { enum: ["bug", "feature"] });
const looseJson = createParser("json");

export type ParserResults = [
  Expect<Equal<Parsed<typeof text>, string>>,
  Expect<Equal<Parsed<typeof yes>, boolean>>,
  Expect<Equal<Parsed<typeof count>, number>>,
  Expect<Equal<Parsed<typeof list>, string[]>>,
  Expect<Equal<Parsed<typeof pairs>, { key: string; value: string }[]>>,
  Expect<Equal<Parsed<typeof block>, { code: string; language: string }>>,
  Expect<Equal<Parsed<typeof blocks>, { code: string; language: string }[]>>,
  Expect<Equal<Parsed<typeof template>, string>>,
  Expect<Equal<Parsed<typeof label>, "bug" | "feature">>,
  Expect<Equal<Parsed<typeof looseJson>, Record<string, any>>>,
];

// --------------------------------------------------------------- schemas

const reviewSchema = defineSchema({
  type: "object",
  properties: {
    title: { type: "string" },
    risk: { type: "string", enum: ["low", "high"] },
    files: { type: "array", items: { type: "string" } },
    lines: { type: "integer" },
    approved: { type: "boolean" },
  },
  required: ["title", "risk", "files"],
});
type Review = {
  title: string;
  risk: "low" | "high";
  files: string[];
  lines?: number;
  approved?: boolean;
};

const review = createParser("json", { schema: reviewSchema });
const lenientReview = createParser("json", {
  schema: reviewSchema,
  validateSchema: false,
  match: "extract",
});
const reviewList = createParser("listToJson", { schema: reviewSchema });
const inline = createParser("json", {
  schema: {
    type: "object",
    properties: { age: { type: "number" } },
    required: ["age"],
    additionalProperties: false,
  },
});
const items = createParser("json", {
  schema: { type: "array", items: { type: "string" } },
});
const looseList = createParser("listToJson");

/** Both directions, since FromSchema and a written type differ in form only. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type SchemaResults = [
  Expect<Same<Parsed<typeof review>, Review>>,
  Expect<Equal<IsAny<Parsed<typeof review>>, false>>,
  Expect<Equal<Parsed<typeof review>["risk"], "low" | "high">>,
  Expect<Equal<Parsed<typeof review>["files"], string[]>>,
  Expect<Equal<Parsed<typeof review>["lines"], number | undefined>>,
  Expect<Equal<keyof Parsed<typeof review>, keyof Review>>,
  Expect<Same<Parsed<typeof lenientReview>, Review>>,
  Expect<Same<Parsed<typeof reviewList>, Review>>,
  Expect<Equal<Parsed<typeof inline>["age"], number>>,
  Expect<Equal<Parsed<typeof items>, string[]>>,
  Expect<Equal<Parsed<typeof looseList>, Record<string, any>>>,
];

export function misuse() {
  // @ts-expect-error a closed schema has no such property
  review.parse("{}").tilte;
  // @ts-expect-error not a parser
  createParser("yaml");
  // @ts-expect-error stringExtract needs its values
  createParser("stringExtract");
  // @ts-expect-error not a way to match
  createParser("number", { match: "loose" });
  // @ts-expect-error the string parser takes no options
  createParser("string", { match: "exact" });
}

// ------------------------------------------------------- custom parsers

const lengths = createCustomParser("lengths", (input, context) => ({
  length: input.length,
  trace: context.traceId,
}));
class Upper extends BaseParser<{ upper: string }> {
  constructor() {
    super("upper");
  }
  parse(input: string): { upper: string } {
    return { upper: input.toUpperCase() };
  }
}
const upper = new Upper();

export type CustomResults = [
  Expect<
    Equal<
      Parsed<typeof lengths>,
      { length: number; trace: string | undefined }
    >
  >,
  Expect<Equal<Parsed<typeof upper>, { upper: string }>>,
  Expect<Equal<Parameters<typeof lengths.parserFn>[0], string>>,
];

// ------------------------------------------------------- exported options

export type OptionTypes = [
  Expect<Equal<BooleanParserMatch, "exact" | "extract">>,
  Expect<Equal<NumberParserMatch, "exact" | "extract">>,
  Expect<Equal<JsonParserMatch, "exact" | "extract">>,
  Expect<Equal<StringExtractMatch, "exact" | "word" | "substring">>,
  Expect<Equal<BooleanParserOptions["match"], BooleanParserMatch | undefined>>,
  Expect<Equal<NumberParserOptions["match"], NumberParserMatch | undefined>>,
  Expect<Equal<JsonParserOptions["match"], JsonParserMatch | undefined>>,
  Expect<
    Equal<JsonParserOptions<typeof reviewSchema>["schema"], typeof reviewSchema | undefined>
  >,
  Expect<
    Equal<StringExtractParserOptions<["a", "b"]>["enum"], ["a", "b"]>
  >,
];
