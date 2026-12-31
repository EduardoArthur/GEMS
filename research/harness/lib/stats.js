/**
 * Nonparametric statistics for small samples of migration runs. Small samples use the exact distribution
 * given the observed ranks, ties included; larger ones the normal approximation with tie and continuity corrections.
 */

const finite = values => values.filter(Number.isFinite);

export function median(values) {
  const sorted = finite(values).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Average ranks, 1-based, with ties sharing their mean rank. */
export function ranks(values) {
  const order = values.map((value, index) => [value, index]).sort((a, b) => a[0] - b[0]);
  const result = new Array(values.length);
  for (let start = 0; start < order.length;) {
    let end = start;
    while (end + 1 < order.length && order[end + 1][0] === order[start][0]) end++;
    const rank = (start + end) / 2 + 1;
    for (let index = start; index <= end; index++) result[order[index][1]] = rank;
    start = end + 1;
  }
  return result;
}

function normalCdf(z) {
  // Abramowitz and Stegun 7.1.26 approximation of erf.
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** Sum of t³ − t over the groups of tied values, for the variance corrections. */
function tieTerm(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.values()].reduce((sum, t) => sum + (t ** 3 - t), 0);
}

/** Twice the smaller tail of an exact distribution, Map(statistic -> arrangements), at the observed value. */
function exactP(distribution, observed) {
  let total = 0;
  let lower = 0;
  let upper = 0;
  for (const [statistic, count] of distribution) {
    total += count;
    if (statistic <= observed) lower += count;
    if (statistic >= observed) upper += count;
  }
  return Math.min(1, (2 * Math.min(lower, upper)) / total);
}

const addCount = (distribution, statistic, count) => distribution.set(statistic, (distribution.get(statistic) ?? 0) + count);

/** Mann-Whitney U, two-sided. Exact when both samples are small. */
export function mannWhitney(x, y) {
  const a = finite(x);
  const b = finite(y);
  const m = a.length;
  const n = b.length;
  if (!m || !n) return null;
  const all = [...a, ...b];
  const r = ranks(all);
  const rankSum = r.slice(0, m).reduce((sum, value) => sum + value, 0);
  const u = rankSum - (m * (m + 1)) / 2;
  const total = m + n;
  if (m * n <= 400) {
    // sums[k] = rank sums of every choice of k observations, for the smaller sample; mid-ranks are multiples of 0.5, so sums are exact.
    const size = Math.min(m, n);
    const sums = Array.from({ length: size + 1 }, () => new Map());
    sums[0].set(0, 1);
    for (const rank of r) {
      for (let k = size; k > 0; k--) for (const [sum, count] of sums[k - 1]) addCount(sums[k], sum + rank, count);
    }
    const observed = m <= n ? rankSum : (total * (total + 1)) / 2 - rankSum;
    return { u, p: exactP(sums[size], observed), method: 'exact' };
  }
  const variance = (m * n / 12) * ((total + 1) - tieTerm(all) / (total * (total - 1)));
  if (variance <= 0) return { u, p: 1, method: 'normal' };
  const z = (Math.abs(u - (m * n) / 2) - 0.5) / Math.sqrt(variance);
  return { u, p: Math.min(1, 2 * (1 - normalCdf(Math.max(z, 0)))), method: 'normal' };
}

/** Wilcoxon signed-rank on paired differences, two-sided; zero differences are dropped. Exact up to 25 pairs. */
export function wilcoxonSignedRank(differences) {
  const d = finite(differences).filter(value => value !== 0);
  const n = d.length;
  if (!n) return { w: 0, n: 0, p: 1, method: 'exact' };
  const sizes = d.map(Math.abs);
  const r = ranks(sizes);
  const w = d.reduce((sum, value, index) => sum + (value > 0 ? r[index] : 0), 0);
  if (n <= 25) {
    // Each rank is either in the positive sum or not.
    let sums = new Map([[0, 1]]);
    for (const rank of r) {
      const next = new Map(sums);
      for (const [sum, count] of sums) addCount(next, sum + rank, count);
      sums = next;
    }
    return { w, n, p: exactP(sums, w), method: 'exact' };
  }
  const variance = (n * (n + 1) * (2 * n + 1)) / 24 - tieTerm(sizes) / 48;
  const z = (Math.abs(w - (n * (n + 1)) / 4) - 0.5) / Math.sqrt(variance);
  return { w, n, p: Math.min(1, 2 * (1 - normalCdf(Math.max(z, 0)))), method: 'normal' };
}

/** Cliff's delta: P(x > y) - P(x < y), with the magnitude thresholds of Romano et al. (2006). */
export function cliffsDelta(x, y) {
  const a = finite(x);
  const b = finite(y);
  if (!a.length || !b.length) return null;
  let greater = 0;
  let less = 0;
  for (const value of a) {
    for (const other of b) {
      if (value > other) greater++;
      else if (value < other) less++;
    }
  }
  const delta = (greater - less) / (a.length * b.length);
  const size = Math.abs(delta);
  const magnitude = size < 0.147 ? 'negligible' : size < 0.33 ? 'small' : size < 0.474 ? 'medium' : 'large';
  return { delta, magnitude };
}

/** Deterministic pseudo-random numbers (mulberry32), so bootstrap intervals are reproducible. */
export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Percentile bootstrap interval for median(treatment) - median(baseline). */
export function bootstrapMedianDifference(baseline, treatment, { samples = 2000, level = 0.95, seed = 20261205 } = {}) {
  const a = finite(baseline);
  const b = finite(treatment);
  if (!a.length || !b.length) return null;
  const next = random(seed);
  const resample = values => values.map(() => values[Math.floor(next() * values.length)]);
  const differences = [];
  for (let index = 0; index < samples; index++) differences.push(median(resample(b)) - median(resample(a)));
  differences.sort((x, y) => x - y);
  const tail = (1 - level) / 2;
  return {
    difference: median(b) - median(a),
    low: differences[Math.floor(tail * samples)],
    high: differences[Math.min(samples - 1, Math.ceil((1 - tail) * samples) - 1)]
  };
}

/** Fisher's exact test for a 2x2 table [[a, b], [c, d]], two-sided. */
export function fisherExact([[a, b], [c, d]]) {
  const logFactorial = n => {
    let sum = 0;
    for (let i = 2; i <= n; i++) sum += Math.log(i);
    return sum;
  };
  const row1 = a + b;
  const row2 = c + d;
  const col1 = a + c;
  const total = row1 + row2;
  const probability = x => Math.exp(logFactorial(row1) + logFactorial(row2) + logFactorial(col1) + logFactorial(total - col1) -
    logFactorial(total) - logFactorial(x) - logFactorial(row1 - x) - logFactorial(col1 - x) - logFactorial(row2 - col1 + x));
  const observed = probability(a);
  let p = 0;
  for (let x = Math.max(0, col1 - row2); x <= Math.min(row1, col1); x++) {
    const value = probability(x);
    if (value <= observed * (1 + 1e-9)) p += value;
  }
  return Math.min(1, p);
}

/** Holm step-down adjustment of a family of p-values, in the original order. */
export function holm(pValues) {
  const order = pValues.map((p, index) => [p, index]).filter(([p]) => Number.isFinite(p)).sort((x, y) => x[0] - y[0]);
  const adjusted = pValues.map(p => (Number.isFinite(p) ? null : p));
  let running = 0;
  order.forEach(([p, index], position) => {
    running = Math.max(running, Math.min(1, p * (order.length - position)));
    adjusted[index] = running;
  });
  return adjusted;
}

/** Cohen's kappa for two raters over the same items. */
export function cohensKappa(first, second) {
  if (first.length !== second.length || !first.length) return null;
  const labels = [...new Set([...first, ...second])];
  const n = first.length;
  const observed = first.filter((label, index) => label === second[index]).length / n;
  const expected = labels.reduce((sum, label) =>
    sum + (first.filter(value => value === label).length / n) * (second.filter(value => value === label).length / n), 0);
  return { kappa: expected === 1 ? 1 : (observed - expected) / (1 - expected), observed, expected, items: n };
}
