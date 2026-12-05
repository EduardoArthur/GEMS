/** Token counters shared by the usage records and the assistants' session readers. */

export const fields = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'cache_write_input_tokens'];

export const counter = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function readCounters(usage) {
  return Object.fromEntries(fields.map(key => [key, counter(usage?.[key])]));
}

export function hasUsage(usage) {
  return counter(usage.input_tokens) !== null && counter(usage.output_tokens) !== null;
}

/** Sum of the readings; a field is unknown when any reading lacks it. */
export function totalUsage(values) {
  const counts = Object.fromEntries(fields.map(key => {
    const readings = values.map(value => counter(value[key]));
    return [key, readings.length && readings.every(count => count !== null)
      ? counter(readings.reduce((sum, count) => sum + count, 0)) : null];
  }));
  return { ...counts, total_tokens: hasUsage(counts) ? counter(counts.input_tokens + counts.output_tokens) : null };
}

/** Difference between two cumulative readings. */
export function delta(current, previous) {
  return Object.fromEntries(fields.map(key => [key,
    current[key] === null || previous[key] === null ? null : counter(current[key] - previous[key])
  ]));
}
