// ../hooks/price.ts
var PRICES = [
  [/fable-5-2|mythos-5-2/, 8, 0.2, 40],
  [/fable-5-1|mythos-5-1/, 10, 0.25, 50],
  [/fable|mythos/, 10, 1, 50],
  [/opus-5-5/, 4, 0.2, 20],
  [/opus/, 5, 0.5, 25],
  [/sonnet-5-5/, 2, 0.1, 10],
  [/sonnet-5/, 2, 0.2, 10],
  [/sonnet/, 3, 0.3, 15],
  [/haiku-5/, 0.1, 0.01, 0.5],
  [/haiku/, 1, 0.1, 5]
];
function priceUsd(model, u) {
  const p = PRICES.find(([re]) => re.test(model ?? ""));
  if (!p) return void 0;
  const [, input0, read0, out0] = p;
  const tier = /haiku-5/.test(model ?? "") && (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) > 1e5 ? 5 : 1;
  const [input, read, out] = [input0 * tier, read0 * tier, out0 * tier];
  const written = u.cache_creation_input_tokens ?? 0;
  const hour = Math.min(written, u.ephemeral_1h_input_tokens ?? u.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  return ((u.input_tokens ?? 0) * input + (u.cache_read_input_tokens ?? 0) * read + (written - hour) * input * 1.25 + hour * input * 2 + (u.output_tokens ?? 0) * out) / 1e6;
}
function costUsd(model, u) {
  const known = (u.iterations?.length ? u.iterations : [u]).flatMap((step) => priceUsd(step.model ?? model, step) ?? []);
  return known.length ? known.reduce((n, usd) => n + usd, 0) : void 0;
}
export {
  costUsd,
  priceUsd
};
