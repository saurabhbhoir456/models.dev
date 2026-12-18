import { z } from "zod";

import type { SyncProvider, SyncedModel } from "../index.js";

const endpoint = "https://api.cheaperinference.com/public/models";

// The public quote uses decimal USD strings per million tokens. Avoid coercing
// an empty string or a missing quote into a zero-dollar price.
const rate = z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number).pipe(z.number().finite().nonnegative());
const entry = z.object({
  id: z.string().min(1),
  model_type: z.string(),
  is_visible: z.boolean(),
  is_free: z.boolean(),
  supported_endpoints: z.array(z.string()),
  default_pricing_scope: z.object({
    protocol: z.string(),
    serviceTier: z.string(),
    pricingVariant: z.string(),
    zdr: z.boolean(),
  }).nullish(),
  pricing_scopes: z.array(z.object({ scope: z.object({
    protocol: z.string(),
    serviceTier: z.string(),
    zdr: z.boolean(),
  }) })).optional(),
  input_per_million: rate,
  output_per_million: rate,
  cache_read_per_million: rate.nullable(),
  cache_write_per_million: rate.nullable(),
  above_threshold: z.object({
    applies_when: z.literal("prompt_tokens_above_threshold"),
    input_token_price_threshold: z.number().int().nonnegative(),
    input_per_million: rate,
    output_per_million: rate,
    cache_read_input_per_million: rate.nullish(),
    cache_write_input_per_million: rate.nullish(),
  }).nullish(),
});
const catalog = z.object({ models: z.array(entry).min(1) });
type Quote = z.infer<typeof entry>;

function eligible(row: Quote) {
  const scope = row.default_pricing_scope;
  return row.model_type === "text" && row.is_visible
    && row.supported_endpoints.includes("/v1/chat/completions")
    && scope?.protocol === "chat_completions" && scope.serviceTier === "standard"
    && scope.pricingVariant === "default" && !scope.zdr
    && row.pricing_scopes?.some(({ scope: s }) =>
      s.protocol === "chat_completions" && s.serviceTier === "standard" && !s.zdr)
    && (row.is_free || (row.input_per_million > 0 && row.output_per_million > 0));
}

export const cheaperinference = {
  id: "cheaperinference",
  name: "Cheaper Inference",
  modelsDir: "providers/cheaperinference/models",
  skipCreates: true,
  trackMissingModels: false,
  deleteMissing: false,
  async fetchModels() {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Cheaper Inference catalog request failed: ${response.status}`);
    return response.json();
  },
  parseModels(raw) {
    const rows = catalog.parse(raw).models.filter(eligible);
    if (!rows.length) throw new Error("Cheaper Inference returned no standard chat quotes");
    if (new Set(rows.map((row) => row.id)).size !== rows.length) {
      throw new Error("Duplicate Cheaper Inference model ID");
    }
    return rows;
  },
  translateModel(row, context) {
    const authored = context.authored(row.id);
    if (!authored?.cost || !context.existing(row.id)) return undefined;
    const { id: _id, cost, ...rest } = authored;

    // An effective cache rate alone does not prove cache support on a route.
    const cache = (read: number | null | undefined, write: number | null | undefined) => ({
      ...(cost.cache_read !== undefined && read != null ? { cache_read: read } : {}),
      ...(cost.cache_write !== undefined && write != null ? { cache_write: write } : {}),
    });
    const high = row.above_threshold;
    const tier = high && {
      tier: { type: "context" as const, size: high.input_token_price_threshold },
      input: high.input_per_million,
      output: high.output_per_million,
      ...cache(high.cache_read_input_per_million, high.cache_write_input_per_million),
    };
    return {
      id: row.id,
      model: {
        ...rest,
        cost: {
          ...cost,
          input: row.input_per_million,
          output: row.output_per_million,
          ...cache(row.cache_read_per_million, row.cache_write_per_million),
          ...(tier ? { tiers: [tier] } : {}),
        },
      } as SyncedModel,
    };
  },
} satisfies SyncProvider<Quote>;
