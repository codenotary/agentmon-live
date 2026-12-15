// Dollars per million tokens: input, cache read, output; a cache write costs 1.25 × input for five minutes and 2 × for an hour on every model. The first match wins.
// shortcut: list prices of 2026-12 by model family, update when a price changes or a family arrives.
const PRICES: [RegExp, number, number, number][] = [
  [/fable-5-2|mythos-5-2/, 8, 0.2, 40],
  [/fable-5-1|mythos-5-1/, 10, 0.25, 50],
  [/fable|mythos/, 10, 1, 50],
  [/opus-5-5/, 4, 0.2, 20],
  [/opus/, 5, 0.5, 25],
  [/sonnet-5-5/, 2, 0.1, 10],
  [/sonnet-5/, 2, 0.2, 10],
  [/sonnet/, 3, 0.3, 15],
  [/haiku-5/, 0.1, 0.01, 0.5],
  [/haiku/, 1, 0.1, 5],
]

// `ephemeral_1h_input_tokens`: the part of the cache write kept for an hour; a transcript has it under `cache_creation`.
export type Usage = { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number; ephemeral_1h_input_tokens?: number; cache_creation?: { ephemeral_1h_input_tokens?: number } }
// One of a request's steps: a call to the advisor runs on its own model, and the request's totals leave it out.
type Step = Usage & { model?: string }

// What one request cost; undefined for a model the table does not know.
export function priceUsd(model: string | undefined, u: Usage): number | undefined {
  const p = PRICES.find(([re]) => re.test(model ?? ''))
  if (!p) return undefined
  const [, input0, read0, out0] = p
  // Haiku 5.5 charges five times its rates once the prompt passes 100k tokens.
  const tier = /haiku-5/.test(model ?? '') && (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) > 100_000 ? 5 : 1
  const [input, read, out] = [input0 * tier, read0 * tier, out0 * tier]
  const written = u.cache_creation_input_tokens ?? 0
  const hour = Math.min(written, u.ephemeral_1h_input_tokens ?? u.cache_creation?.ephemeral_1h_input_tokens ?? 0)
  return ((u.input_tokens ?? 0) * input + (u.cache_read_input_tokens ?? 0) * read + (written - hour) * input * 1.25 + hour * input * 2 + (u.output_tokens ?? 0) * out) / 1e6
}

// What one request cost with its advisor calls; undefined when the table knows none of its models.
export function costUsd(model: string | undefined, u: Usage & { iterations?: readonly Step[] }): number | undefined {
  const known = (u.iterations?.length ? u.iterations : [u]).flatMap((step: Step) => priceUsd(step.model ?? model, step) ?? [])
  return known.length ? known.reduce((n, usd) => n + usd, 0) : undefined
}
