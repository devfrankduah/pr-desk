import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BaseParser,
  CustomParser,
  LlmFunctionParser,
  LlmNativeFunctionParser,
  OpenAiFunctionParser,
  createChatPrompt,
  createCustomParser,
  createLlmExecutor,
  createParser,
  defineSchema,
  useLlm,
} from "llm-exe";
import { failureOf } from "./_support.ts";
import type { Output } from "./_support.ts";

type Parses = { parse: (text: string) => unknown };
/** [what the reply looks like, the reply, the value, a finding if it fails] */
type Good = [string, string, unknown, string?];
/** [what the reply looks like, the reply, context.reason, more context] */
type Bad = [string, string, string, Record<string, unknown>?, string?];

function checkParser(
  label: string,
  parser: Parses,
  good: Good[],
  bad: Bad[] = [],
) {
  for (const [name, reply, expected, todo] of good) {
    test(`${label} reads ${name}`, { todo: todo ?? false }, () => {
      assert.deepEqual(parser.parse(reply), expected);
    });
  }
  for (const [name, reply, reason, more, todo] of bad) {
    test(`${label} refuses ${name}`, { todo: todo ?? false }, async () => {
      const { code, category, context } = await failureOf(() =>
        parser.parse(reply),
      );
      assert.equal(code, "parser.parse_failed");
      assert.equal(category, "parser");
      assert.equal(context.reason, reason);
      assert.equal(context.inputLength, reply.length);
      for (const [key, value] of Object.entries(more ?? {})) {
        assert.deepEqual(context[key], value, key);
      }
    });
  }
}

const fence = "```";

// -------------------------------------------------------------------- string

checkParser("string", createParser("string"), [
  ["plain text", "Hello there", "Hello there"],
  ["surrounding whitespace, untouched", "  Hello \r\n", "  Hello \r\n"],
  ["unicode", "Akwaaba 👋 café", "Akwaaba 👋 café"],
  ["JSON, untouched", '{"a": 1}', '{"a": 1}'],
  ["nothing", "", ""],
]);

// -------------------------------------------------------------------- number

checkParser(
  "number",
  createParser("number"),
  [
    ["a bare number", "42", 42],
    ["a number in a sentence", "The answer is 42.", 42],
    ["a decimal that ends a sentence", "It costs 3.14.", 3.14],
    ["a negative", "The change was -7 points", -7],
    ["an explicit plus", "+7", 7],
    ["zero", "0", 0],
    ["a leading dot", "about .5 of it", 0.5],
    ["thousands separators", "1,234", 1234],
    ["millions with decimals", "Total: 1,234,567.89", 1234567.89],
    ["dollars", "$1,299.99", 1299.99],
    ["euros before the number", "€20", 20],
    ["a percentage", "Confidence: 87.5%", 87.5],
    ["an exponent", "6.02e23", 6.02e23],
    ["a negative exponent", "1.5E-3", 0.0015],
    ["bold markdown", "**42**", 42],
    ["parentheses", "(42)", 42],
    ["a code span", "`42`", 42],
    ["a number on its own line", "Here you go:\n\n42\n", 42],
    ["CRLF", "42\r\n", 42],
    ["a spaced unit", "5 kg", 5],
    [
      "a typographic minus",
      "The change was \u22127 points",
      -7,
      "U+2212 is ignored, so minus 7 is returned as 7",
    ],
    ["a minus before the currency", "-$5.00", -5, "the sign is skipped, so minus 5 is returned as 5"],
    ["a minus after the currency", "$-5.00", -5],
  ],
  [
    ["nothing", "", "empty_input"],
    ["only whitespace", " \n\t", "empty_input"],
    ["prose", "I don't know", "no_numeric_value"],
    ["a version", "v2", "no_numeric_value"],
    ["an ordinal", "42nd", "no_numeric_value"],
    ["a range in words", "Between 3 and 5", "ambiguous_number", { matchCount: 2 }],
    ["a tight comma list", "1,2,3", "ambiguous_number", { matchCount: 3 }],
    ["a spaced comma list", "1, 2, 3", "ambiguous_number", { matchCount: 3 }],
    ["a comma list of hundreds", "10,20,300", "ambiguous_number", { matchCount: 3 }],
    ["a date", "2026-12-23", "ambiguous_number", { matchCount: 3 }],
    ["a European decimal", "1.234,56", "ambiguous_number", { matchCount: 2 }],
    ["badly grouped thousands", "1,00,000", "ambiguous_number"],
    ["a fraction", "1/2", "ambiguous_number", { matchCount: 2 }],
    ["a number too large to hold", "1e400", "invalid_number"],
  ],
);

checkParser(
  "number exact",
  createParser("number", { match: "exact" }),
  [
    ["a bare number", "42", 42],
    ["whitespace around it", "\n 42 \r\n", 42],
    ["thousands separators", "-1,234.5", -1234.5],
    ["an exponent", "1e3", 1000],
    ["a leading dot", ".5", 0.5],
  ],
  [
    ["a unit", "5 dollars", "not_exact", { matchCount: 1 }],
    ["two numbers", "3 or 4", "not_exact", { matchCount: 2 }],
    ["prose", "none", "no_numeric_value"],
    ["nothing", "", "empty_input"],
    ["only whitespace", "  ", "empty_input"],
    ["a number too large to hold", "1e400", "invalid_number"],
  ],
);

test("number exact suggests extract only when extract would work", async () => {
  const parser = createParser("number", { match: "exact" });
  const one = await failureOf(() => parser.parse("5 dollars"));
  assert.equal(String(one.context.resolution).includes('match: "extract"'), true);
  assert.equal(one.message.includes('match: "extract"'), true);
  const two = await failureOf(() => parser.parse("3 or 4"));
  assert.equal(two.context.resolution, undefined);
  assert.equal(two.message, "Input is not an exact numeric value.");
});

// ------------------------------------------------------------------- boolean

checkParser(
  "boolean",
  createParser("boolean"),
  [
    ["true", "true", true],
    ["false", "false", false],
    ["yes", "yes", true],
    ["no", "no", false],
    ["y", "y", true],
    ["n", "n", false],
    ["1", "1", true],
    ["0", "0", false],
    ["capitals", "TRUE", true],
    ["whitespace around it", "\n No \r\n", false],
  ],
  [
    ["punctuation", "Yes.", "not_exact", { matchCount: 1 }],
    ["an explanation", "No, it isn't", "not_exact"],
    ["both answers", "yes or no", "not_exact", { matchCount: 2 }],
    ["a digit in prose", "Step 0 failed", "unrecognized_boolean"],
    ["a near miss", "nope", "unrecognized_boolean"],
    ["a word that starts with yes", "yesterday", "unrecognized_boolean"],
    ["nothing", "", "empty_input"],
    ["only whitespace", " \t", "empty_input"],
  ],
);

checkParser(
  "boolean extract",
  createParser("boolean", { match: "extract" }),
  [
    ["punctuation", "Yes.", true],
    ["an explanation", "No, it isn't", false],
    ["bold markdown", "**True**", true],
    ["the same answer twice", "Yes. Yes!", true],
    ["a digit, as documented", "Option 1 is better", true],
    ["a zero, as documented", "Step 0 failed", false],
  ],
  [
    ["both answers", "yes or no", "ambiguous_boolean", { matchCount: 2 }],
    ["three answers", "yes, no, and true", "ambiguous_boolean", { matchCount: 3 }],
    ["a yes and a zero", "Yes, I found 0 issues", "ambiguous_boolean"],
    ["a word that contains one", "Nothing notable yesterday", "unrecognized_boolean"],
    ["an accented near miss", "nó", "unrecognized_boolean"],
    ["nothing", "", "empty_input"],
  ],
);

// ------------------------------------------------------------- stringExtract

const directions = ["stop", "go forward", "turn left", "turn right"] as const;

checkParser(
  "stringExtract",
  createParser("stringExtract", { enum: directions }),
  [
    ["the value", "stop", "stop"],
    ["other capitals and a period", "Go Forward.", "go forward"],
    ["a sentence", "I think you should turn left here", "turn left"],
    ["markdown", "**turn right**", "turn right"],
    ["quotes", '"stop"', "stop"],
    ["the same value twice", "Stop! I said stop!", "stop"],
  ],
  [
    ["two values", "stop, then turn left", "ambiguous_enum_match", { matchCount: 2 }],
    ["a longer word", "stopping", "no_enum_match"],
    ["no value", "reverse", "no_enum_match", { expected: [...directions] }],
    ["nothing", "", "empty_input"],
  ],
);

checkParser(
  "stringExtract with symbols and accents",
  createParser("stringExtract", { enum: ["c++", "c", "café", "naïve"] }),
  [
    ["an accented value", "A CAFÉ, please", "café"],
    ["an accented value in a sentence", "that is naïve.", "naïve"],
  ],
  [["a value inside another word", "cat cafés", "no_enum_match"]],
);

checkParser(
  "stringExtract substring",
  createParser("stringExtract", { enum: ["cat", "dog"], match: "substring" }),
  [
    ["a value inside a word", "concatenate", "cat"],
    ["other capitals", "DOGS", "dog"],
  ],
  [
    ["two values", "cats and dogs", "ambiguous_enum_match", { matchCount: 2 }],
    ["no value", "bird", "no_enum_match"],
  ],
);

checkParser(
  "stringExtract exact",
  createParser("stringExtract", { enum: ["low", "high"], match: "exact" }),
  [
    ["the value", "low", "low"],
    ["whitespace and capitals", " HIGH\n", "high"],
  ],
  [
    ["a sentence", "it is low", "no_enum_match"],
    ["punctuation", "low.", "no_enum_match"],
    ["nothing", "", "empty_input"],
  ],
);

checkParser(
  "stringExtract case sensitive",
  createParser("stringExtract", { enum: ["US", "us"], ignoreCase: false }),
  [
    ["the capital value", "The US market", "US"],
    ["the lower case value", "Tell us", "us"],
  ],
  [["another case", "Us", "no_enum_match"]],
);

checkParser(
  "stringExtract without values",
  createParser("stringExtract", { enum: [] }),
  [],
  [["anything", "stop", "no_enum_values"]],
);

// --------------------------------------------------------------- listToArray

const listCases: Good[] = [
  ["dashes", "- one\n- two", ["one", "two"]],
  ["asterisks", "* one\n* two", ["one", "two"]],
  ["numbers", "1. one\n2. two\n10. ten", ["one", "two", "ten"]],
  ["bullets", "• one\n•two", ["one", "two"]],
  ["plain lines", "one\ntwo", ["one", "two"]],
  ["blank lines between items", "\n- one\n\n\n- two\n", ["one", "two"]],
  ["CRLF", "- one\r\n- two\r\n", ["one", "two"]],
  ["indentation", "  - one\n    - two", ["one", "two"]],
  ["a single marked item", "- one", ["one"]],
  ["dashes inside an item", "- a - b\n- c", ["a - b", "c"]],
  ["duplicates", "- one\n- one", ["one", "one"]],
  ["unicode", "- café\n- 東京", ["café", "東京"]],
  ["a decimal at the start of plain lines", "3.5 stars\n4 stars", ["3.5 stars", "4 stars"]],
];

checkParser("listToArray", createParser("listToArray"), listCases, [
  ["one line of prose", "I could not find any.", "not_list_like"],
  ["prose before the list", "Here you go:\n- one\n- two", "mixed_list_markers"],
  ["nothing", "", "empty_input"],
  ["only blank lines", "\n \r\n", "empty_input"],
]);

// ------------------------------------------------------------ listToKeyValue

checkParser(
  "listToKeyValue",
  createParser("listToKeyValue"),
  [
    [
      "pairs",
      "Getting Started: To get started\nSetup: To set up",
      [
        { key: "Getting Started", value: "To get started" },
        { key: "Setup", value: "To set up" },
      ],
    ],
    [
      "a marked list",
      "- Color: Red\r\n- Size: Large",
      [
        { key: "Color", value: "Red" },
        { key: "Size", value: "Large" },
      ],
    ],
    ["colons in the value", "URL: https://a.test:80/x", [{ key: "URL", value: "https://a.test:80/x" }]],
    ["an empty value", "Notes:", [{ key: "Notes", value: "" }]],
    [
      "duplicate keys",
      "Tag: a\nTag: b",
      [
        { key: "Tag", value: "a" },
        { key: "Tag", value: "b" },
      ],
    ],
  ],
  [
    ["a line without a colon", "Color: Red\n\nLarge", "malformed_line", { lineIndex: 2 }],
    ["a line without a key", ": Red", "empty_key"],
    ["prose before the list", "Result\n- Color: Red", "mixed_list_markers"],
    ["nothing", "", "empty_input"],
  ],
);

checkParser(
  "listToKeyValue camelCase",
  createParser("listToKeyValue", { keyTransform: "camelCase" }),
  [["spaced keys", "First Name: Ama", [{ key: "firstName", value: "Ama" }]]],
);

// ---------------------------------------------------------------- listToJson

checkParser(
  "listToJson",
  createParser("listToJson"),
  [
    [
      "pairs",
      "Color: Red\nName: Apple\nItem Type: Fruit",
      { color: "Red", name: "Apple", itemType: "Fruit" },
    ],
    ["snake and kebab keys", "first_name: Ama\nlast-name: Mensah", { firstName: "Ama", lastName: "Mensah" }],
    ["colons in the value", "At: 10:30", { at: "10:30" }],
    ["an empty value", "Notes:", { notes: "" }],
    ["numbers as text", "Age: 89", { age: "89" }],
    [
      "keys that are camelCase already",
      "firstName: Ama",
      { firstName: "Ama" },
      'the camelCase transform lowercases them: "firstName" becomes "firstname"',
    ],
    [
      "keys in another alphabet",
      "名前: Ama\n年齢: 30",
      { 名前: "Ama", 年齢: "30" },
      "the camelCase transform drops letters outside a-z, so both keys become empty and it throws duplicate_key",
    ],
  ],
  [
    ["duplicate keys", "Color: Red\ncolor: Blue", "duplicate_key"],
    ["a line without a colon", "Color: Red\nLarge", "malformed_line", { lineIndex: 1 }],
    ["a line without a key", ": Red", "empty_key"],
    ["nothing", " ", "empty_input"],
  ],
);

checkParser(
  "listToJson preserve",
  createParser("listToJson", { keyTransform: "preserve" }),
  [["keys as written", "First Name: Ama", { "First Name": "Ama" }]],
);

const personSchema = defineSchema({
  type: "object",
  properties: {
    name: { type: "string" },
    age: { type: "integer" },
    member: { type: "boolean", default: false },
  },
  required: ["name", "age"],
});

checkParser(
  "listToJson with a schema",
  createParser("listToJson", { schema: personSchema }),
  [
    ["typed values", "Name: Ama\nAge: 30\nMember: true", { name: "Ama", age: 30, member: true }],
    ["a default", "Name: Ama\nAge: 30", { name: "Ama", age: 30, member: false }],
  ],
);

test("listToJson with a schema says why it refused", async () => {
  const parser = createParser("listToJson", { schema: personSchema });
  const { code, context } = await failureOf(() => parser.parse("Name: Ama"));
  assert.equal(code, "parser.schema_validation_failed");
  assert.equal(context.parser, "listToJson");
  assert.equal(context.reason, "schema_validation_failed");
});

// ---------------------------------------------------------------------- json

checkParser(
  "json",
  createParser("json"),
  [
    ["an object", '{"a": 1}', { a: 1 }],
    ["an array", "[1, 2]", [1, 2]],
    ["whitespace around it", '\n {"a": 1} \r\n', { a: 1 }],
    ["a json fence", `${fence}json\n{"a": 1}\n${fence}`, { a: 1 }],
    ["a plain fence", `${fence}\n{"a": 1}\n${fence}`, { a: 1 }],
    ["a fence with CRLF", `${fence}json\r\n{"a": 1}\r\n${fence}\r\n`, { a: 1 }],
    ["a fence inside a string", '{"code": "```js\\nx\\n```"}', { code: "```js\nx\n```" }],
    ["unicode", '{"city": "東京", "e": "\\u00e9"}', { city: "東京", e: "é" }],
    ["nested values and null", '{"a": {"b": [null, false, 0, ""]}}', { a: { b: [null, false, 0, ""] } }],
    ["an empty object", "{}", {}],
    ["a byte order mark", '\uFEFF{"a": 1}', { a: 1 }],
  ],
  [
    ["prose before it", 'Sure! {"a": 1}', "invalid_json"],
    ["a trailing comma", '{"a": 1,}', "invalid_json"],
    ["single quotes", "{'a': 1}", "invalid_json"],
    ["a truncated object", '{"a": 1, "b": [1, 2', "invalid_json"],
    ["a bare string", '"hi"', "invalid_json_root_type"],
    ["a bare number", "42", "invalid_json_root_type"],
    ["null", "null", "invalid_json_root_type"],
    ["nothing", "", "empty_input"],
    ["only whitespace", "\n", "empty_input"],
  ],
);

checkParser(
  "json extract",
  createParser("json", { match: "extract" }),
  [
    ["prose around it", 'Sure! {"a": 1} Hope that helps.', { a: 1 }],
    ["a fence inside prose", `Here:\n${fence}json\n{"a": 1}\n${fence}\nDone.`, { a: 1 }],
    ["braces inside a string", 'Result: {"t": "a } b { c"}', { t: "a } b { c" }],
    ["escaped quotes", 'Result: {"t": "say \\"hi\\" }"}', { t: 'say "hi" }' }],
    ["an array in prose", "The ids are [1, 2].", [1, 2]],
    ["brackets that aren't JSON before it", '[see note] {"a": 1}', { a: 1 }],
    ["only JSON", '{"a": 1}', { a: 1 }],
  ],
  [
    ["two objects", '{"a": 1} and {"b": 2}', "ambiguous_json_match", { matchCount: 2 }],
    ["an object literal", '{name: "x", tags: ["a"]}', "no_json_value"],
    ["prose", "I could not do that.", "no_json_value"],
    ["a truncated object", 'Sure: {"a": 1, "b": [1, 2', "truncated_json"],
    ["nothing", "", "empty_input"],
  ],
);

test("json points at the syntax error in the original reply", async () => {
  const parser = createParser("json");
  const positions = async (reply: string) =>
    (await failureOf(() => parser.parse(reply))).context.errorPosition;
  // The runtime reports where the brace after the trailing comma is.
  assert.equal(await positions('{"a": 1,}'), 8);
  assert.equal(await positions('  {"a": 1,}'), 10);
  assert.equal(await positions(`${fence}json\n{"a": 1,}\n${fence}`), 16);
});

test("json suggests extract only when extract would work", async () => {
  const parser = createParser("json");
  const around = await failureOf(() => parser.parse('Sure! {"a": 1}'));
  assert.equal(
    String(around.context.resolution).includes('match: "extract"'),
    true,
  );
  const cut = await failureOf(() => parser.parse('Sure! {"a": 1'));
  assert.equal(cut.context.resolution, undefined);
});

test("json passes a value that is parsed already through", () => {
  assert.deepEqual(createParser("json").parse({ a: 1 }), { a: 1 });
});

test("json with a schema applies defaults and keeps falsy values", () => {
  const parser = createParser("json", {
    schema: defineSchema({
      type: "object",
      properties: {
        name: { type: "string" },
        count: { type: "integer", default: 0 },
        done: { type: "boolean", default: false },
        note: { type: "string", default: "" },
        nested: {
          type: "object",
          properties: { level: { type: "string", default: "low" } },
        },
      },
      required: ["name"],
    }),
  });
  assert.deepEqual(parser.parse('{"name": "", "nested": {}}'), {
    name: "",
    count: 0,
    done: false,
    note: "",
    nested: { level: "low" },
  });
});

const schemaFailures: [string, string, string][] = [
  ["a missing required field", '{"name": "Ama"}', "age"],
  ["a number sent as text", '{"name": "Ama", "age": "30"}', "age"],
  ["a decimal for an integer", '{"name": "Ama", "age": 30.5}', "age"],
  ["a field the schema doesn't have", '{"name": "Ama", "age": 30, "x": 1}', "x"],
];

for (const [name, reply, field] of schemaFailures) {
  test(`json with a schema refuses ${name}`, async () => {
    const parser = createParser("json", { schema: personSchema });
    const { code, context } = await failureOf(() => parser.parse(reply));
    assert.equal(code, "parser.schema_validation_failed");
    assert.equal(context.parser, "json");
    assert.equal(context.reason, "schema_validation_failed");
    const errors = context.schemaErrors;
    assert.equal(Array.isArray(errors) && errors.length, 1);
    assert.equal(JSON.stringify(errors).includes(field), true);
  });
}

test("A schema default does not stand in for a required field", async () => {
  const parser = createParser("json", {
    schema: defineSchema({
      type: "object",
      properties: { size: { type: "string", default: "m" } },
      required: ["size"],
    }),
  });
  const { code } = await failureOf(() => parser.parse("{}"));
  assert.equal(code, "parser.schema_validation_failed");
});

test("validateSchema false strips unknown fields and skips required", () => {
  const parser = createParser("json", {
    schema: personSchema,
    validateSchema: false,
  });
  assert.deepEqual(parser.parse('{"name": "Ama", "x": 1}'), {
    name: "Ama",
    member: false,
  });
});

test("json with a schema for a list checks every item", async () => {
  const parser = createParser("json", {
    schema: {
      type: "array",
      items: { type: "object", properties: { id: { type: "integer" } } },
    },
  });
  assert.deepEqual(parser.parse('[{"id": 1}, {"id": 2}]'), [
    { id: 1 },
    { id: 2 },
  ]);
  const { code } = await failureOf(() => parser.parse('[{"id": "x"}]'));
  assert.equal(code, "parser.schema_validation_failed");
});

test("json extract works together with a schema", () => {
  const parser = createParser("json", {
    schema: personSchema,
    match: "extract",
  });
  assert.deepEqual(parser.parse('OK: {"name": "Ama", "age": 30}'), {
    name: "Ama",
    age: 30,
    member: false,
  });
});

test(
  "Changing one parsed result leaves the next one alone",
  { todo: "an object or array default is handed out by reference, so editing a result edits the schema" },
  () => {
    const parser = createParser("json", {
      schema: defineSchema({
        type: "object",
        properties: {
          tags: { type: "array", items: { type: "string" }, default: [] },
        },
      }),
    });
    parser.parse("{}").tags?.push("edited");
    assert.deepEqual(parser.parse("{}"), { tags: [] });
  },
);

test("A reply can't reach the prototype of other objects", () => {
  const reply = '{"__proto__": {"polluted": true}, "constructor": {"x": 1}}';
  createParser("json").parse(reply);
  createParser("json", { match: "extract" }).parse(`x ${reply}`);
  createParser("listToJson", { keyTransform: "preserve" }).parse(
    "__proto__: polluted",
  );
  assert.equal(Reflect.get({}, "polluted"), undefined);
});

// --------------------------------------------------------- markdownCodeBlock

const typescriptBlock = `${fence}typescript\nconst a = 1;\n${fence}`;

checkParser(
  "markdownCodeBlock",
  createParser("markdownCodeBlock"),
  [
    [
      "a block in prose",
      `Below:\n\n${typescriptBlock}\n\nDone.`,
      { language: "typescript", code: "const a = 1;\n" },
    ],
    ["no language", `${fence}\nx\n${fence}`, { language: "", code: "x\n" }],
    ["symbols in the language", `${fence}c++\nx\n${fence}`, { language: "c++", code: "x\n" }],
    ["an info string", `${fence}js title="a.js"\nx\n${fence}`, { language: "js", code: "x\n" }],
    ["tildes", `~~~py\nx = 1\n~~~`, { language: "py", code: "x = 1\n" }],
    [
      "a longer fence around a shorter one",
      `${fence}\`md\n${fence}js\nx\n${fence}\n${fence}\``,
      { language: "md", code: `${fence}js\nx\n${fence}\n` },
    ],
    [
      "indentation inside the block",
      `${fence}\nif x:\n    y\n${fence}`,
      { language: "", code: "if x:\n    y\n" },
    ],
    ["an empty block", `${fence}js\n${fence}`, { language: "js", code: "" }],
    ["blank lines inside", `${fence}\na\n\nb\n${fence}`, { language: "", code: "a\n\nb\n" }],
    ["unicode", `${fence}\n"東京"\n${fence}`, { language: "", code: '"東京"\n' }],
    [
      "an inline code span in the prose",
      `Use ${fence}x${fence} inline.\n${typescriptBlock}`,
      { language: "typescript", code: "const a = 1;\n" },
    ],
  ],
  [
    ["prose", "No code here.", "no_code_block"],
    ["two blocks", `${typescriptBlock}\n${typescriptBlock}`, "multiple_code_blocks", { matchCount: 2 }],
    ["a block that never closes", `${fence}js\nx`, "malformed_code_block"],
    ["nothing", "", "empty_input"],
  ],
);

test("markdownCodeBlock keeps CRLF out of the language", () => {
  const { language, code } = createParser("markdownCodeBlock").parse(
    `${fence}js\r\nx\r\n${fence}\r\n`,
  );
  assert.equal(language, "js");
  assert.equal(code.trimEnd(), "x");
});

checkParser(
  "markdownCodeBlocks",
  createParser("markdownCodeBlocks"),
  [
    ["prose", "No code here.", []],
    [
      "blocks in order",
      `First:\n${typescriptBlock}\nThen:\n${fence}sh\nls\n${fence}`,
      [
        { language: "typescript", code: "const a = 1;\n" },
        { language: "sh", code: "ls\n" },
      ],
    ],
    ["nothing", "", []],
  ],
  [["a last block that never closes", `${typescriptBlock}\n${fence}js\nx`, "malformed_code_block"]],
);

// ----------------------------------------------------- replaceStringTemplate

test("replaceStringTemplate fills the reply from attributes", () => {
  const parser = createParser("replaceStringTemplate");
  assert.equal(
    parser.parse("Hello {{name}}! Order #{{orderId}} shipped.", {
      name: "Alice",
      orderId: "12345",
    }),
    "Hello Alice! Order #12345 shipped.",
  );
  assert.equal(parser.parse("Hello {{name}}!", {}), "Hello !");
  assert.equal(parser.parse("Plain"), "Plain");
});

test(
  "replaceStringTemplate gets the executor's input as attributes",
  { todo: "an executor hands it the execution context instead of the input, so {{name}} comes out blank" },
  async () => {
    const executor = createLlmExecutor({
      llm: useLlm("openai.chat-mock.v1", { mockResponse: "Hello {{name}}!" }),
      prompt: createChatPrompt<{ name: string }>("Greet {{name}}"),
      parser: createParser("replaceStringTemplate"),
    });
    assert.equal(await executor.execute({ name: "Ama" }), "Hello Ama!");
  },
);

test("replaceStringTemplate names a broken template", async () => {
  const parser = createParser("replaceStringTemplate");
  const { code, context } = await failureOf(() => parser.parse("Hi {{#if x}}"));
  assert.equal(code, "parser.parse_failed");
  assert.equal(context.reason, "template_replacement_failed");
});

test("replaceStringTemplate refuses attributes that aren't an object", async () => {
  const parser = createParser("replaceStringTemplate");
  const { code, context } = await failureOf(() => parser.parse("Hi", ["a"]));
  assert.equal(code, "parser.invalid_input");
  assert.equal(context.reason, "invalid_attributes");
});

// ------------------------------------------------------------------- custom

test("A custom parser gets the reply and the execution context", async () => {
  const parser = createCustomParser("shout", (text, context) => ({
    text: text.toUpperCase(),
    topic: context.execution.input.topic,
    executor: context.executor.name,
  }));
  const executor = createLlmExecutor({
    name: "shouter",
    llm: useLlm("openai.chat-mock.v1", { mockResponse: "hi" }),
    prompt: createChatPrompt<{ topic: string }>("{{topic}}"),
    parser,
  });
  assert.deepEqual(await executor.execute({ topic: "rain" }), {
    text: "HI",
    topic: "rain",
    executor: "shouter",
  });
});

test("CustomParser and createCustomParser are the same thing", () => {
  const made = createCustomParser("size", (text) => text.length);
  assert.equal(made instanceof CustomParser, true);
  assert.equal(made instanceof BaseParser, true);
  assert.equal(made.name, "size");
  assert.equal(new CustomParser("size", (text) => text.length).parse("abc"), 3);
});

test("A parser class of one's own works in an executor", async () => {
  class WordCount extends BaseParser<number> {
    constructor() {
      super("wordCount");
    }
    parse(text: string): number {
      return text.split(/\s+/).filter(Boolean).length;
    }
  }
  const executor = createLlmExecutor({
    llm: useLlm("openai.chat-mock.v1", { mockResponse: "one two three" }),
    prompt: createChatPrompt("Hi"),
    parser: new WordCount(),
  });
  assert.equal(await executor.execute({}), 3);
});

// ----------------------------------------------------------- function parsers

const toolReply: Output = {
  id: "1",
  created: 1,
  stopReason: "tool_calls",
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  content: [
    {
      type: "function_use",
      functionId: "call_1",
      name: "lookup",
      input: { id: 1 },
    },
  ],
};
const textReply: Output = {
  ...toolReply,
  stopReason: "stop",
  content: [{ type: "text", text: "42" }],
};

test("LlmFunctionParser returns tool calls whole and parses text", () => {
  const parser = new LlmFunctionParser({ parser: createParser("number") });
  assert.deepEqual(parser.parse(toolReply), toolReply.content);
  assert.equal(parser.parse(textReply), 42);
});

test("LlmNativeFunctionParser returns the first call and parses text", () => {
  const parser = new LlmNativeFunctionParser({ parser: createParser("number") });
  assert.deepEqual(parser.parse(toolReply), {
    name: "lookup",
    arguments: { id: 1 },
  });
  assert.equal(parser.parse(textReply), 42);
  assert.equal(OpenAiFunctionParser, LlmNativeFunctionParser);
});

// ----------------------------------------------------------- shared failures

const everyParser: [string, () => { parse: (text: never) => unknown }][] = [
  ["string", () => createParser("string")],
  ["number", () => createParser("number")],
  ["boolean", () => createParser("boolean")],
  ["stringExtract", () => createParser("stringExtract", { enum: ["a"] })],
  ["listToArray", () => createParser("listToArray")],
  ["listToKeyValue", () => createParser("listToKeyValue")],
  ["listToJson", () => createParser("listToJson")],
  ["json", () => createParser("json")],
  ["markdownCodeBlock", () => createParser("markdownCodeBlock")],
  ["markdownCodeBlocks", () => createParser("markdownCodeBlocks")],
  ["replaceStringTemplate", () => createParser("replaceStringTemplate")],
];

for (const [name, make] of everyParser) {
  for (const [received, value] of [
    ["null", null],
    ["undefined", undefined],
    ["number", 42],
    ["array", ["yes"]],
    ["object", { answer: "yes" }],
  ] as const) {
    // json also takes a value that is already parsed.
    if (name === "json" && typeof value === "object" && value !== null) continue;
    test(`${name} refuses ${received} instead of a string`, async () => {
      const { code, context } = await failureOf(() =>
        // @ts-expect-error a parser only takes the reply's text
        make().parse(value),
      );
      assert.equal(code, "parser.invalid_input");
      assert.equal(context.reason, "invalid_input_type");
      assert.equal(context.received, received);
      assert.equal(context.parser, name);
    });
  }
}

test("A parser error doesn't carry the reply's text", async () => {
  const reply = "PATIENT-RECORD-7781 maybe perhaps";
  for (const [name, make] of [
    ["number", () => createParser("number", { match: "exact" })],
    ["boolean", () => createParser("boolean")],
    ["json", () => createParser("json")],
    ["stringExtract", () => createParser("stringExtract", { enum: ["a"] })],
    ["listToArray", () => createParser("listToArray")],
    ["listToJson", () => createParser("listToJson")],
    ["markdownCodeBlock", () => createParser("markdownCodeBlock")],
  ] satisfies [string, () => Parses][]) {
    const { error, message } = await failureOf(() => make().parse(reply));
    const text = `${message} ${JSON.stringify(error.context)}`;
    assert.equal(text.includes("PATIENT"), false, name);
  }
});

test("createParser lists the parsers it knows for one it doesn't", async () => {
  const { code, context } = await failureOf(() =>
    // @ts-expect-error not a parser
    createParser("yaml"),
  );
  assert.equal(code, "parser.invalid_type");
  assert.equal(context.parser, "yaml");
  assert.deepEqual(
    Array.isArray(context.availableParsers) && [...context.availableParsers].sort(),
    everyParser.map(([name]) => name).sort(),
  );
});
