import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bootstrapMedianDifference, cliffsDelta, cohensKappa, fisherExact, holm, mannWhitney, median, ranks, wilcoxonSignedRank
} from '../../research/harness/lib/stats.js';

const close = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≉ ${expected}`);

test('computes medians and tied ranks', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.deepEqual(ranks([10, 20, 20, 30]), [1, 2.5, 2.5, 4]);
});

/** Two-sided exact p by enumeration: twice the smaller tail of the statistic over every arrangement. */
function enumerated(statistics, observed) {
  const tail = keep => statistics.filter(keep).length / statistics.length;
  return Math.min(1, 2 * Math.min(tail(value => value <= observed + 1e-9), tail(value => value >= observed - 1e-9)));
}

test('uses the exact Mann-Whitney distribution for small samples, with and without ties', () => {
  const separated = mannWhitney([1, 2, 3], [4, 5, 6]);
  assert.deepEqual([separated.u, separated.method], [0, 'exact']);
  close(separated.p, 0.1);
  const overlapping = mannWhitney([1, 3, 5], [2, 4, 6]);
  close(overlapping.p, 0.7);
  // Failure counts often tie; the normal approximation gave 0.047 where the smallest exact value is 0.1.
  const constant = mannWhitney([1, 1, 1], [0, 0, 0]);
  assert.equal(constant.method, 'exact');
  close(constant.p, 0.1);
  assert.equal(mannWhitney([2, 2], [2, 2, 2]).p, 1);
  for (const [x, y] of [[[1, 1, 2], [2, 3, 3]], [[0, 0, 1, 4], [0, 2, 2]], [[5, 1, 1], [1, 2, 2, 2, 7]]]) {
    const all = ranks([...x, ...y]);
    const sums = Array.from({ length: 2 ** all.length }, (_, set) => all.filter((_, index) => set >> index & 1))
      .filter(chosen => chosen.length === x.length).map(chosen => chosen.reduce((sum, rank) => sum + rank, 0));
    close(mannWhitney(x, y).p, enumerated(sums, all.slice(0, x.length).reduce((sum, rank) => sum + rank, 0)));
    close(mannWhitney(y, x).p, mannWhitney(x, y).p);
  }
  const many = Array.from({ length: 30 }, (_, index) => index % 7);
  assert.equal(mannWhitney(many, many.map(value => value + 1)).method, 'normal');
});

test('uses the exact signed-rank distribution and drops zero differences', () => {
  const all = wilcoxonSignedRank([1, 2, 3, 4, 5]);
  assert.deepEqual([all.w, all.n], [15, 5]);
  close(all.p, 0.0625);
  const mixed = wilcoxonSignedRank([0, -1, 2, 3]);
  assert.deepEqual([mixed.w, mixed.n], [5, 3]);
  close(mixed.p, 0.5);
  close(wilcoxonSignedRank([1, 1, 1, 1, 1]).p, 0.0625);
  const tied = [1, 1, -1, 2, 2, 3];
  const size = ranks(tied.map(Math.abs));
  const sums = Array.from({ length: 2 ** tied.length }, (_, set) => size.reduce((sum, rank, index) => sum + (set >> index & 1 ? rank : 0), 0));
  const { w, p, method } = wilcoxonSignedRank(tied);
  assert.equal(method, 'exact');
  close(p, enumerated(sums, w));
});

test('measures effect size, success rates and multiple comparisons', () => {
  assert.deepEqual(cliffsDelta([1, 2, 3], [4, 5, 6]), { delta: -1, magnitude: 'large' });
  assert.equal(cliffsDelta([1, 2], [1, 2]).magnitude, 'negligible');
  close(fisherExact([[3, 0], [0, 3]]), 0.1);
  close(fisherExact([[5, 0], [0, 5]]), 2 / 252);
  assert.deepEqual(holm([0.01, 0.04, 0.03]), [0.03, 0.06, 0.06]);
});

test('bootstraps a reproducible interval and computes Cohen\'s kappa', () => {
  const first = bootstrapMedianDifference([10, 11, 12, 13, 14], [5, 6, 7, 8, 9]);
  assert.equal(first.difference, -5);
  assert.ok(first.low <= -5 && first.high >= -5 && first.high < 0);
  assert.deepEqual(bootstrapMedianDifference([10, 11, 12, 13, 14], [5, 6, 7, 8, 9]), first);
  const kappa = cohensKappa(['a', 'a', 'b', 'b'], ['a', 'b', 'b', 'b']);
  close(kappa.kappa, 0.5);
  assert.equal(cohensKappa(['a'], ['a', 'b']), null);
});
