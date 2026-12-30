/**
 * Normalized token counters. Providers count differently, so the normalized record keeps one meaning:
 * - input_total: every input token processed, cached or not;
 * - input_cached: input tokens served from cache (subset of input_total);
 * - input_cache_write: input tokens written to cache (subset of input_total, Anthropic only);
 * - output: generated tokens, including reasoning where the provider counts it there;
 * - reasoning: reasoning tokens when reported separately (subset of output for OpenAI models).
 * Unknown counters stay null.
 */
const usageFields = ['input_total', 'input_cached', 'input_cache_write', 'output', 'reasoning'];

const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);

/** OpenAI/Codex counters: input_tokens already includes cached_input_tokens. */
export function fromCodex(usage) {
  if (!usage) return null;
  return {
    input_total: count(usage.input_tokens),
    input_cached: count(usage.cached_input_tokens),
    input_cache_write: count(usage.cache_write_input_tokens),
    output: count(usage.output_tokens),
    reasoning: count(usage.reasoning_output_tokens)
  };
}

/** Anthropic/Claude Code counters: input_tokens excludes cache reads and cache writes; thinking is part of output. */
export function fromClaude(usage) {
  if (!usage) return null;
  const input = count(usage.input_tokens);
  const read = count(usage.cache_read_input_tokens) ?? 0;
  const write = count(usage.cache_creation_input_tokens) ?? 0;
  return {
    input_total: input === null ? null : input + read + write,
    input_cached: count(usage.cache_read_input_tokens),
    input_cache_write: count(usage.cache_creation_input_tokens),
    output: count(usage.output_tokens),
    reasoning: count(usage.output_tokens_details?.thinking_tokens)
  };
}

export function totalTokens(usage) {
  if (!usage || usage.input_total === null || usage.output === null) return null;
  return usage.input_total + usage.output;
}

/** Sum records field by field. A field is known only when every record reports it. */
export function sumUsage(records) {
  const present = records.filter(Boolean);
  return Object.fromEntries(usageFields.map(field => {
    const values = present.map(record => record[field] ?? null);
    return [field, values.length && !values.includes(null) ? values.reduce((total, value) => total + value, 0) : null];
  }));
}
