import assert from "node:assert/strict";
import { test } from "node:test";
import { createEmbedding } from "llm-exe";
import type { EmbeddingContentItem, EmbeddingProviderKey } from "llm-exe";
import type { WireReply } from "../../testing/wire.ts";
import {
  assertNoSecrets,
  environmentSecrets,
  failureOf,
  withWire,
} from "./_support.ts";

type Embedder = ReturnType<typeof createEmbedding>;
type Limits = { numOfAttempts?: number; timeout?: number };

const titan = "amazon.titan-embed-text-v2:0";
const cohereV3 = "cohere.embed-english-v3";
const cohereV4 = "cohere.embed-v4:0";
const bedrockUrl = (model: string, region = "us-west-2") =>
  `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(model)}/invoke`;

const openAiVectors = (
  vectors: number[][],
  order = vectors.map((_vector, index) => index),
): WireReply => ({
  body: {
    object: "list",
    model: "text-embedding-3-small",
    data: order.map((index) => ({
      object: "embedding",
      index,
      embedding: vectors[index],
    })),
    usage: { prompt_tokens: 8, total_tokens: 8 },
  },
});
const titanVector = (embedding: number[]): WireReply => ({
  body: {
    embedding,
    embeddingsByType: { float: embedding },
    inputTextTokenCount: 6,
  },
});
const tokenHeaders = {
  "content-type": "application/json",
  "x-amzn-bedrock-input-token-count": "9",
};
const cohereV3Vectors = (vectors: number[][]): WireReply => ({
  headers: tokenHeaders,
  body: {
    id: "emb-1",
    texts: vectors.map((_vector, index) => `text ${index}`),
    embeddings: vectors,
    response_type: "embeddings_floats",
  },
});
const cohereV4Vectors = (vectors: number[][]): WireReply => ({
  headers: tokenHeaders,
  body: {
    id: "emb-1",
    embeddings: { float: vectors },
    response_type: "embeddings_by_type",
  },
});

const picture: EmbeddingContentItem = {
  content: [
    { type: "text", text: "The retrieval pipeline" },
    { type: "image_url", image_url: { url: "data:image/png;base64,aWJv" } },
  ],
};
const caption: EmbeddingContentItem = {
  content: [{ type: "text", text: "Just words" }],
};

// ---------------------------------------------------------------- requests

type RequestCase = {
  name: string;
  embedder: () => Embedder;
  input: Parameters<Embedder["call"]>[0];
  reply: WireReply;
  url: string;
  body: Record<string, unknown>;
};
const one = [[0.1, -0.2]];
const two = [
  [0.1, -0.2],
  [0.3, 0.4],
];
const openAi = (options: Parameters<typeof createEmbedding<"openai.embedding.v1">>[1] = {}) =>
  createEmbedding("openai.embedding.v1", {
    model: "text-embedding-3-small",
    ...options,
  });
const cohere = (
  options: Partial<
    Parameters<typeof createEmbedding<"amazon:cohere.embedding.v1">>[1]
  > = {},
) =>
  createEmbedding("amazon:cohere.embedding.v1", { model: cohereV4, ...options });

const openAiUrl = "https://api.openai.com/v1/embeddings";
const requests: RequestCase[] = [
  {
    name: "OpenAI with one text",
    embedder: () => openAi(),
    input: "Hello",
    reply: openAiVectors(one),
    url: openAiUrl,
    body: { input: "Hello", model: "text-embedding-3-small", dimensions: 1536 },
  },
  {
    name: "OpenAI with a batch",
    embedder: () => openAi(),
    input: ["Hello", "Bye"],
    reply: openAiVectors(two),
    url: openAiUrl,
    body: {
      input: ["Hello", "Bye"],
      model: "text-embedding-3-small",
      dimensions: 1536,
    },
  },
  {
    name: "OpenAI with its own dimensions",
    embedder: () => openAi({ dimensions: 512 }),
    input: "Hello",
    reply: openAiVectors(one),
    url: openAiUrl,
    body: { input: "Hello", model: "text-embedding-3-small", dimensions: 512 },
  },
  {
    name: "An OpenAI-compatible server",
    embedder: () =>
      openAi({
        baseUrl: "http://localhost:8000/v1",
        openAiApiKey: "not-needed",
        model: "BAAI/bge-base-en-v1.5",
        dimensions: 768,
      }),
    input: "Hello",
    reply: openAiVectors(one),
    url: "http://localhost:8000/v1/embeddings",
    body: { input: "Hello", model: "BAAI/bge-base-en-v1.5", dimensions: 768 },
  },
  {
    name: "Titan",
    embedder: () => createEmbedding("amazon.embedding.v1", { model: titan }),
    input: "Hello",
    reply: titanVector([0.1, -0.2]),
    url: bedrockUrl(titan),
    body: { inputText: "Hello", dimensions: 512 },
  },
  {
    name: "Titan in another region with its own dimensions",
    embedder: () =>
      createEmbedding("amazon.embedding.v1", {
        model: titan,
        awsRegion: "eu-west-1",
        dimensions: 256,
      }),
    input: "Hello",
    reply: titanVector([0.1, -0.2]),
    url: bedrockUrl(titan, "eu-west-1"),
    body: { inputText: "Hello", dimensions: 256 },
  },
  {
    name: "Cohere v3 with one text",
    embedder: () => cohere({ model: cohereV3 }),
    input: "Hello",
    reply: cohereV3Vectors(one),
    url: bedrockUrl(cohereV3),
    body: { texts: ["Hello"], input_type: "search_document" },
  },
  {
    name: "Cohere v3 leaves its fixed size out",
    embedder: () => cohere({ model: cohereV3, dimensions: 1024 }),
    input: "Hello",
    reply: cohereV3Vectors(one),
    url: bedrockUrl(cohereV3),
    body: { texts: ["Hello"], input_type: "search_document" },
  },
  {
    name: "Cohere v4 with a batch and every option",
    embedder: () =>
      cohere({ inputType: "search_query", truncate: "RIGHT", dimensions: 256 }),
    input: ["Hello", "Bye"],
    reply: cohereV4Vectors(two),
    url: bedrockUrl(cohereV4),
    body: {
      texts: ["Hello", "Bye"],
      input_type: "search_query",
      truncate: "RIGHT",
      output_dimension: 256,
    },
  },
  {
    name: "Cohere v4 with text and images",
    embedder: () => cohere(),
    input: [picture, caption],
    reply: cohereV4Vectors(two),
    url: bedrockUrl(cohereV4),
    body: { inputs: [picture, caption], input_type: "search_document" },
  },
  {
    name: "Cohere v4 with the imageInputs option",
    embedder: () => cohere({ imageInputs: [picture] }),
    input: "ignored",
    reply: cohereV4Vectors(one),
    url: bedrockUrl(cohereV4),
    body: { inputs: [picture], input_type: "search_document" },
  },
  {
    name: "Cohere v4 prefers the call's own images over imageInputs",
    embedder: () => cohere({ imageInputs: [picture] }),
    input: [caption],
    reply: cohereV4Vectors(one),
    url: bedrockUrl(cohereV4),
    body: { inputs: [caption], input_type: "search_document" },
  },
];
for (const row of requests) {
  test(`${row.name}: request`, async () => {
    await withWire([row.reply], async (wire) => {
      await row.embedder().call(row.input);
      const [request] = wire.calls;
      assert.equal(request?.method, "POST");
      assert.equal(request?.url, row.url);
      assert.deepEqual(request?.body, row.body);
      assert.equal(request?.headerNames.includes("authorization"), true);
      assert.equal(request?.headerNames.includes("content-type"), true);
      assert.equal(
        request?.headerNames.includes("x-amz-date"),
        row.url.includes("amazonaws.com"),
      );
    });
  });
}

test("OpenAI sends the encoding format it is given", async () => {
  // The docs list encodingFormat; the published options type leaves it out.
  const options = { model: "text-embedding-3-small", encodingFormat: "float" };
  await withWire([openAiVectors(one)], async (wire) => {
    await createEmbedding("openai.embedding.v1", options).call("Hello");
    assert.deepEqual(wire.calls[0]?.body, {
      input: "Hello",
      model: "text-embedding-3-small",
      dimensions: 1536,
      encoding_format: "float",
    });
  });
});

test(
  "OpenAI models before v3 get no dimensions field",
  {
    todo: "dimensions: 1536 is always sent; OpenAI only supports the field on text-embedding-3 and later",
  },
  async () => {
    await withWire([openAiVectors(one)], async (wire) => {
      await openAi({ model: "text-embedding-ada-002" }).call("Hello");
      assert.deepEqual(wire.calls[0]?.body, {
        input: "Hello",
        model: "text-embedding-ada-002",
      });
    });
  },
);

// ----------------------------------------------------------------- results

type ResultCase = {
  name: string;
  embedder: () => Embedder;
  reply: WireReply;
  model: string;
  usage: Record<string, number>;
  vectors: number[][];
  id?: string;
};
const results: ResultCase[] = [
  {
    name: "OpenAI",
    embedder: () => openAi(),
    reply: openAiVectors(two),
    model: "text-embedding-3-small",
    usage: { input_tokens: 8, output_tokens: 0, total_tokens: 8 },
    vectors: two,
  },
  {
    name: "Titan",
    embedder: () => createEmbedding("amazon.embedding.v1", { model: titan }),
    reply: titanVector([0.1, -0.2]),
    model: titan,
    usage: { input_tokens: 6, output_tokens: 0, total_tokens: 6 },
    vectors: one,
  },
  {
    name: "Cohere v3",
    embedder: () => cohere({ model: cohereV3 }),
    reply: cohereV3Vectors(two),
    model: cohereV3,
    usage: { input_tokens: 9, output_tokens: 0, total_tokens: 9 },
    vectors: two,
    id: "emb-1",
  },
  {
    name: "Cohere v4",
    embedder: () => cohere(),
    reply: cohereV4Vectors(two),
    model: cohereV4,
    usage: { input_tokens: 9, output_tokens: 0, total_tokens: 9 },
    vectors: two,
    id: "emb-1",
  },
  {
    name: "Cohere without token headers",
    embedder: () => cohere(),
    reply: { body: { id: "emb-1", embeddings: { float: one } } },
    model: cohereV4,
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    vectors: one,
    id: "emb-1",
  },
];
for (const row of results) {
  test(`${row.name}: result`, async () => {
    await withWire([row.reply], async () => {
      const embedding = await row.embedder().call("Hello");
      const { id, created, ...result } = embedding.getResult();
      assert.deepEqual(result, {
        model: row.model,
        usage: row.usage,
        embedding: row.vectors,
      });
      if (row.id) assert.equal(id, row.id);
      else assert.match(id, /^\S+$/);
      assert.equal(Math.abs(Date.now() - created) < 5000, true);
      assert.deepEqual(embedding.getEmbedding(), row.vectors[0]);
      assert.deepEqual(embedding.getEmbedding(0), row.vectors[0]);
      assert.deepEqual(embedding.getEmbedding(1), row.vectors[1] ?? []);
      assert.deepEqual(embedding.getEmbedding(99), []);
    });
  });
}

test(
  "OpenAI vectors follow their index, not their arrival",
  { todo: "data[].index is ignored, so vectors can be paired with the wrong text" },
  async () => {
    await withWire([openAiVectors(two, [1, 0])], async () => {
      const embedding = await openAi().call(["Hello", "Bye"]);
      assert.deepEqual(embedding.getEmbedding(0), two[0]);
      assert.deepEqual(embedding.getEmbedding(1), two[1]);
    });
  },
);

test("One embedder can serve several calls at once", async () => {
  const embedder = openAi();
  const echo = (value: number) => openAiVectors([[value]]);
  await withWire([echo(1), echo(2), echo(3)], async () => {
    const vectors = await Promise.all(
      ["a", "b", "c"].map(async (text) =>
        (await embedder.call(text)).getEmbedding(),
      ),
    );
    assert.deepEqual(vectors, [[1], [2], [3]]);
  });
});

// ------------------------------------------------------- refused before send

for (const [name, embedder, input] of [
  ["OpenAI", () => openAi(), [picture]],
  [
    "Titan",
    () => createEmbedding("amazon.embedding.v1", { model: titan }),
    [picture],
  ],
] satisfies [string, () => Embedder, EmbeddingContentItem[]][]) {
  test(`${name} refuses images before it sends anything`, async () => {
    await withWire([], async () => {
      const { code, category } = await failureOf(() => embedder().call(input));
      assert.equal(code, "embedding.unsupported_input");
      assert.equal(category, "embedding");
    });
  });
}

test("A batch that mixes text and images is refused", async () => {
  await withWire([], async () => {
    const { code, message } = await failureOf(() =>
      // @ts-expect-error a batch is all text or all content items
      cohere().call(["Hello", picture]),
    );
    assert.equal(code, "embedding.unsupported_input");
    assert.match(message, /mixes/);
  });
});

for (const dimensions of [256, 512, 1536]) {
  test(`Cohere v3 refuses ${dimensions} dimensions`, async () => {
    await withWire([], async () => {
      const { code, context } = await failureOf(() =>
        cohere({ model: cohereV3, dimensions }).call("Hello"),
      );
      assert.equal(code, "embedding.unsupported_dimensions");
      assert.equal(context.dimensions, dimensions);
      assert.equal(context.expected, 1024);
    });
  });
}

test("An embedding provider must be a known one", async () => {
  const missing = await failureOf(() =>
    // @ts-expect-error a provider is required
    createEmbedding(undefined, {}),
  );
  assert.equal(missing.code, "embedding.missing_provider");
  const unknown = await failureOf(() =>
    // @ts-expect-error not a provider key
    createEmbedding("acme.embedding.v1", {}),
  );
  assert.equal(unknown.code, "embedding.invalid_provider");
  assert.deepEqual(unknown.context.availableProviders, [
    "openai.embedding.v1",
    "amazon.embedding.v1",
    "amazon:cohere.embedding.v1",
  ] satisfies EmbeddingProviderKey[]);
});

// ---------------------------------------------------------------- failures

const failing: [string, (limits?: Limits) => Embedder, WireReply][] = [
  [
    "OpenAI",
    (limits) => openAi({ jitter: "none", maxDelay: 5, ...limits }),
    openAiVectors(one),
  ],
  [
    "Titan",
    (limits) =>
      createEmbedding("amazon.embedding.v1", {
        model: titan,
        jitter: "none",
        maxDelay: 5,
        ...limits,
      }),
    titanVector([0.1, -0.2]),
  ],
  [
    "Cohere",
    (limits) => cohere({ jitter: "none", maxDelay: 5, ...limits }),
    cohereV4Vectors(one),
  ],
];
const statuses = [
  [400, "embedding.provider_invalid_request", 1],
  [401, "embedding.provider_auth_failed", 1],
  [403, "embedding.provider_auth_failed", 1],
  [404, "embedding.provider_http_error", 2],
  [429, "embedding.provider_rate_limited", 2],
  [500, "embedding.provider_unavailable", 2],
  [503, "embedding.provider_unavailable", 2],
] as const;
const refusal = (status: number, message: string): WireReply => ({
  status,
  body: { error: { message, type: "error" }, message },
});

for (const [name, embedder, ok] of failing) {
  for (const [status, code, calls] of statuses) {
    test(`${name} ${status} is ${code} after ${calls} call(s)`, async () => {
      const quick = embedder({ numOfAttempts: 2 });
      await withWire(
        Array(calls).fill(refusal(status, "The provider said no.")),
        async (wire) => {
          const failure = await failureOf(() => quick.call("Hello"));
          assert.equal(failure.code, code);
          assert.equal(failure.category, "embedding");
          assert.equal(failure.context.status, status);
          assert.match(failure.message, /The provider said no\./);
          assert.equal(wire.calls.length, calls);
          assertNoSecrets(failure.error, quick.getMetadata());
        },
      );
    });
  }

  test(`${name} recovers when the second attempt works`, async () => {
    await withWire([refusal(500, "Try again."), ok], async (wire) => {
      const embedding = await embedder({ numOfAttempts: 2 }).call("Hello");
      assert.deepEqual(embedding.getEmbedding(), [0.1, -0.2]);
      assert.deepEqual(wire.calls[1]?.body, wire.calls[0]?.body);
    });
  });

  test(`${name} retries a dropped connection`, async () => {
    const dropped = new TypeError("fetch failed");
    await withWire([dropped, dropped], async () => {
      const { code } = await failureOf(() =>
        embedder({ numOfAttempts: 2 }).call("Hello"),
      );
      assert.equal(code, "embedding.provider_http_error");
    });
  });

  test(`${name} times out once and does not pay for a retry`, async () => {
    const slow = embedder({ timeout: 25, numOfAttempts: 3 });
    await withWire([{ ...ok, delayMs: 300 }], async (wire) => {
      const { code, context } = await failureOf(() => slow.call("Hello"));
      assert.equal(code, "request.timeout");
      assert.equal(context.timeout, 25);
      assert.equal(wire.calls.length, 1);
    });
  });

  test(`${name} keeps echoed secrets out of its error`, async () => {
    const single = embedder({ numOfAttempts: 1 });
    const [openAiKey = "", , geminiKey = ""] = environmentSecrets();
    const echo = `Bearer ${openAiKey} https://example.test/?key=${geminiKey}`;
    await withWire([refusal(401, echo)], async () => {
      const { error } = await failureOf(() => single.call("Hello"));
      assertNoSecrets(error, single.getMetadata());
    });
  });

  for (const [label, body] of [
    ["an HTML page", "<html><body>Sign in</body></html>"],
    ["an empty object", {}],
    ["null", null],
  ] as const) {
    const works = name === "Cohere" && body !== null;
    test(
      `${name} refuses ${label} as an embedding`,
      {
        todo: works
          ? false
          : "a 200 without vectors gives an empty result or a bare TypeError, not embedding.invalid_response_shape",
      },
      async () => {
        await withWire([{ body }], async () => {
          const { code } = await failureOf(() =>
            embedder({ numOfAttempts: 1 }).call("Hello"),
          );
          assert.equal(code, "embedding.invalid_response_shape");
        });
      },
    );
  }
}

test("Cohere refuses an embedding type it did not ask for", async () => {
  await withWire(
    [{ body: { id: "emb-1", embeddings: { int8: [[1, 2]] } } }],
    async () => {
      const { code, context } = await failureOf(() =>
        cohere({ numOfAttempts: 1 }).call("Hello"),
      );
      assert.equal(code, "embedding.invalid_response_shape");
      assert.deepEqual(context.received, ["int8"]);
    },
  );
});

for (const [name, make] of [
  [
    "Titan",
    () =>
      createEmbedding("amazon.embedding.v1", {
        model: titan,
        awsRegion: "",
        numOfAttempts: 1,
      }),
  ],
  ["Cohere", () => cohere({ awsRegion: "", numOfAttempts: 1 })],
] satisfies [string, () => Embedder][]) {
  test(
    `${name} refuses an empty region before it sends anything`,
    { todo: "the request goes to https://bedrock-runtime..amazonaws.com" },
    async () => {
      await withWire([], async () => {
        const { category } = await failureOf(() => make().call("Hello"));
        assert.equal(["auth", "configuration"].includes(category), true, category);
      });
    },
  );
}

// ------------------------------------------------------- trace and metadata

test("An embedder carries a trace id and counts its calls", async () => {
  const embedder = openAi({ traceId: "trace-1" });
  assert.equal(embedder.getTraceId(), "trace-1");
  embedder.withTraceId("trace-2");
  assert.equal(embedder.getTraceId(), "trace-2");
  await withWire([openAiVectors(one)], () => embedder.call("Hello"));
  const { traceId, metrics } = embedder.getMetadata();
  assert.equal(traceId, "trace-2");
  assert.equal(metrics.total_calls, 1);
  assert.equal(metrics.total_call_success, 1);
  assert.equal(metrics.total_call_error, 0);
});
