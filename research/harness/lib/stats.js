/**
 * Nonparametric statistics for small samples of migration runs. Exact distributions are used when the
 * sample is small and has no ties; otherwise the normal approximation with tie and continuity corrections.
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

const hasTies = values => new Set(values).size !== values.length;

/** Mann-Whitney U, two-sided. Exact when both samples are small and untied. */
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
  if (!hasTies(all) && m * n <= 400) {
    // counts[k] = arrangements with U = k, built one observation at a time.
    const memo = new Map();
    const ways = (i, j, k) => {
      if (k < 0) return 0;
      if (i === 0 || j === 0) return k === 0 ? 1 : 0;
      const key = `${i},${j},${k}`;
      if (!memo.has(key)) memo.set(key, ways(i - 1, j, k - j) + ways(i, j - 1, k));
      return memo.get(key);
    };
    let total = 0;
    let lower = 0;
    let upper = 0;
    for (let k = 0; k <= m * n; k++) {
      const count = ways(m, n, k);
      total += count;
      if (k <= u) lower += count;
      if (k >= u) upper += count;
    }
    return { u, p: Math.min(1, (2 * Math.min(lower, upper)) / total), method: 'exact' };
  }
  const counts = new Map();
  for (const value of all) counts.set(value, (counts.get(value) ?? 0) + 1);
  const tieTerm = [...counts.values()].reduce((sum, t) => sum + (t ** 3 - t), 0);
  const total = m + n;
  const variance = (m * n / 12) * ((total + 1) - tieTerm / (total * (total - 1)));
  if (variance <= 0) return { u, p: 1, method: 'normal' };
  const z = (Math.abs(u - (m * n) / 2) - 0.5) / Math.sqrt(variance);
  return { u, p: Math.min(1, 2 * (1 - normalCdf(Math.max(z, 0)))), method: 'normal' };
}

/** Wilcoxon signed-rank on paired differences, two-sided; zero differences are dropped. */
export function wilcoxonSignedRank(differences) {
  const d = finite(differences).filter(value => value !== 0);
  const n = d.length;
  if (!n) return { w: 0, n: 0, p: 1, method: 'exact' };
  const r = ranks(d.map(Math.abs));
  const w = d.reduce((sum, value, index) => sum + (value > 0 ? r[index] : 0), 0);
  if (!hasTies(d.map(Math.abs)) && n <= 25) {
    const max = (n * (n + 1)) / 2;
    const counts = new Array(max + 1).fill(0);
    counts[0] = 1;
    for (let rank = 1; rank <= n; rank++) {
      for (let sum = max; sum >= rank; sum--) counts[sum] += counts[sum - rank];
    }
    const total = 2 ** n;
    const lower = counts.slice(0, Math.floor(w) + 1).reduce((sum, value) => sum + value, 0);
    const upper = counts.slice(Math.ceil(w)).reduce((sum, value) => sum + value, 0);
    return { w, n, p: Math.min(1, (2 * Math.min(lower, upper)) / total), method: 'exact' };
  }
  const variance = (n * (n + 1) * (2 * n + 1)) / 24;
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
