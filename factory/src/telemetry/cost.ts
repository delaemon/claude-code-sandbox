// Model pricing. An unknown model is cost `null` plus a warning, never 0: a
// zero would be summed into totals and read as "this was free".

import { readFileSync } from "node:fs";

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Price {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  verified: boolean;
}

export interface PricingTable {
  unit: string;
  models: Record<string, Price>;
}

export function loadPricing(url: URL = new URL("./pricing.json", import.meta.url)): PricingTable {
  const t = JSON.parse(readFileSync(url, "utf8")) as PricingTable;
  if (t.unit !== "usd_per_million_tokens") throw new Error(`pricing: unexpected unit ${t.unit}`);
  return t;
}

let defaultTable: PricingTable | undefined;
const warned = new Set<string>();

function defaultWarn(message: string, model: string): void {
  if (warned.has(model)) return;
  warned.add(model);
  process.emitWarning(message, { code: "SFF_UNKNOWN_MODEL_PRICE" });
}

/**
 * Look a model up: exact id first, then the longest listed id that the model
 * extends with a separator ("claude-sonnet-5-5-20261001", "claude-opus-5-5[1m]").
 */
export function priceFor(model: string, table: PricingTable): Price | null {
  if (table.models[model]) return table.models[model];
  let best: string | null = null;
  for (const id of Object.keys(table.models)) {
    if (model.startsWith(id) && /^[-@\[]/.test(model.slice(id.length)) && (!best || id.length > best.length)) {
      best = id;
    }
  }
  return best ? table.models[best] : null;
}

/**
 * USD for one call. Every token class is priced, cache reads included, because
 * this is spend. The contract's "work" (output + cache writes + fresh input)
 * is a token measure and is computed by the analyst, not here.
 */
export function costUsd(
  model: string | undefined | null,
  usage: Usage,
  warn: (message: string, model: string) => void = defaultWarn,
  table?: PricingTable,
): number | null {
  const t = table ?? (defaultTable ??= loadPricing());
  const p = model ? priceFor(model, t) : null;
  if (!p) {
    warn(`no price for model "${model ?? "(none)"}"; cost recorded as null, not 0`, String(model));
    return null;
  }
  const usd =
    (usage.input * p.input + usage.output * p.output + usage.cacheWrite * p.cacheWrite + usage.cacheRead * p.cacheRead) /
    1_000_000;
  return Math.round(usd * 1e9) / 1e9;
}
