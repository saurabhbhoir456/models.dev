import { expect, test } from "bun:test";

import { cheaperinference as sync } from "../src/sync/providers/cheaperinference.js";

const scope = { protocol: "chat_completions", serviceTier: "standard", pricingVariant: "default", zdr: false };
const quote = {
  id: "glm-5.3-flash",
  model_type: "text",
  is_visible: true,
  is_free: false,
  supported_endpoints: ["/v1/chat/completions"],
  default_pricing_scope: scope,
  pricing_scopes: [{ scope }],
  input_per_million: "0.064350",
  output_per_million: "0.214500",
  cache_read_per_million: "0.012870000000000000000000",
  cache_write_per_million: "0.070785000000000000000000",
  reference_input_per_million: "0.150000",
};
const authored = {
  base_model: "zhipuai/glm-5.3-flash",
  cost: { input: 0.06, output: 0.2, cache_read: 0.012 },
};
const context = { authored: () => authored, existing: () => authored };

test("refreshes only authored token costs in USD per million", () => {
  const [row] = sync.parseModels({ models: [quote] });
  const update = sync.translateModel(row!, context);
  expect(update?.model).toEqual({
    ...authored,
    cost: { input: 0.06435, output: 0.2145, cache_read: 0.01287 },
  });
  expect(sync.translateModel(row!, { ...context, authored: () => undefined })).toBeUndefined();
});

test("uses the source context threshold and preserves explicit zero prices", () => {
  const [row] = sync.parseModels({ models: [{
    ...quote,
    above_threshold: {
      applies_when: "prompt_tokens_above_threshold",
      input_token_price_threshold: 272000,
      input_per_million: "0.3",
      output_per_million: "0.9",
      cache_read_input_per_million: "0",
    },
  }] });
  expect(sync.translateModel(row!, context)?.model.cost?.tiers).toEqual([
    { tier: { type: "context", size: 272000 }, input: 0.3, output: 0.9, cache_read: 0 },
  ]);
});

test("ignores non-chat, hidden, batch-only and ZDR quotes", () => {
  const rows = sync.parseModels({ models: [
    quote,
    { ...quote, model_type: "image" },
    { ...quote, is_visible: false },
    { ...quote, pricing_scopes: [{ scope: { ...scope, serviceTier: "batch" } }] },
    { ...quote, default_pricing_scope: { ...scope, zdr: true } },
  ] });
  expect(rows.map((row) => row.id)).toEqual([quote.id]);
});

test("rejects malformed, empty and duplicate catalogs", () => {
  for (const models of [[], [quote, quote], [{ ...quote, input_per_million: "" }]]) {
    expect(() => sync.parseModels({ models })).toThrow();
  }
});
