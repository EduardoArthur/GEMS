import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareManifests, contentMetrics, summarizeHistory, summarizeTurns, sweepCodexSessions } from '../../research/harness/lib/metrics.js';
import { quantile, wilson } from '../../research/harness/lib/report.js';
import { withSandbox } from '../helpers/sandbox.js';

const at = seconds => new Date(Date.UTC(2026, 11, 4, 12, 0, seconds)).toISOString();

test('derives process measures from the GEMS history', () => {
  const entries = [
    { type: 'initialized', timestamp: at(0), phase: 'diagnosis', state: { phase: 'diagnosis' } },
    { type: 'phase-advanced', timestamp: at(10), phase: 'diagnosis', state: { phase: 'planning' } },
    { type: 'plan-approved', timestamp: at(15), phase: 'planning', state: { phase: 'planning' } },
    { type: 'phase-advanced', timestamp: at(20), phase: 'planning', state: { phase: 'implementation' } },
    { type: 'attempt-started', timestamp: at(21), phase: 'implementation', attempt: { unit_id: 'delivery' }, state: { phase: 'implementation' } },
    { type: 'technical-check-finished', timestamp: at(22), phase: 'implementation', check: { outcome: 'failed', failure_kind: 'launch' }, state: { phase: 'implementation' } },
    { type: 'attempt-finished', timestamp: at(23), phase: 'implementation', attempt: { status: 'failed', failure: { action: 'replan' } }, state: { phase: 'implementation' } },
    { type: 'replanned', timestamp: at(30), phase: 'implementation', reason: 'missing executable', state: { phase: 'planning' } },
    { type: 'advance-blocked', timestamp: at(35), phase: 'planning', state: { phase: 'planning' } }
  ];
  const summary = summarizeHistory(entries);
  assert.equal(summary.final_phase, 'planning');
  assert.equal(summary.replans, 1);
  assert.deepEqual(summary.replan_reasons, ['missing executable']);
  assert.deepEqual(summary.attempts_by_unit, { delivery: 1 });
  assert.deepEqual(summary.failure_actions, { replan: 1 });
  assert.deepEqual(summary.check_failures, { launch: 1 });
  assert.equal(summary.advance_blocked, 1);
  assert.deepEqual(summary.phase_time_ms, { diagnosis: 10000, planning: 15000, implementation: 10000 });
});

test('attributes turn usage and developer replies to the phase in force', () => {
  const usage = total => ({ input_total: total, input_cached: 0, input_cache_write: null, output: 10, reasoning: null });
  const summary = summarizeTurns([
    { phase_before: 'diagnosis', rule: 'init', duration_ms: 5, usage: usage(100), cost_usd: null },
    { phase_before: 'diagnosis', rule: 'continue', duration_ms: 7, usage: usage(200), cost_usd: null },
    { phase_before: 'planning', rule: 'approve-plan', duration_ms: 3, usage: null, cost_usd: null }
  ]);
  assert.equal(summary.count, 3);
  assert.equal(summary.without_usage, 1);
  assert.deepEqual(summary.by_rule, { init: 1, continue: 1, 'approve-plan': 1 });
  assert.equal(summary.by_phase.diagnosis.total_tokens, 320);
  assert.equal(summary.by_phase.diagnosis.wall_ms, 12);
  assert.equal(summary.by_phase.planning.total_tokens, null);
});

test('counts byte-identical reuse, new media and source changes', () => {
  const metrics = contentMetrics({
    sourceManifest: { 'a.png': 'h1', 'b.wav': 'h2', 'logic.gml': 'h3' },
    baselineFiles: { 'icon.svg': 'h9' },
    finalFiles: { 'assets/a.png': 'h1', 'assets/new.png': 'h7', 'icon.svg': 'h9' },
    mediaExtensions: ['.png', '.wav', '.svg']
  });
  assert.equal(metrics.source_media, 2);
  assert.equal(metrics.reused_byte_identical, 1);
  assert.equal(metrics.arr_bytes, 0.5);
  assert.deepEqual(metrics.not_reused, ['b.wav']);
  assert.deepEqual(metrics.new_media_paths, ['assets/new.png']);
  assert.deepEqual(compareManifests({ a: '1', b: '2' }, { a: '1', b: '3', c: '4' }), { changed: ['b'], added: ['c'], removed: [] });
});

test('sweeps only the Codex sessions recorded in the run directory', async () => {
  await withSandbox(async ({ path }) => {
    const codexHome = join(path, 'codex');
    const target = join(path, 'run', 'target');
    await mkdir(target, { recursive: true });
    const today = new Date();
    const two = value => String(value).padStart(2, '0');
    const day = join(codexHome, 'sessions', String(today.getUTCFullYear()), two(today.getUTCMonth() + 1), two(today.getUTCDate()));
    await mkdir(day, { recursive: true });
    const session = (id, cwd, totals) => [
      { type: 'session_meta', payload: { id, cwd, thread_source: 'user' } },
      { type: 'turn_context', payload: { model: 'model-x', effort: 'high' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } } } },
      { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: totals } } }
    ].map(line => JSON.stringify(line)).join('\n');
    await writeFile(join(day, 'rollout-a.jsonl'), session('main', target, { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 100, reasoning_output_tokens: 40 }));
    await writeFile(join(day, 'rollout-b.jsonl'), session('sub', target, { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50, reasoning_output_tokens: 10 }));
    await writeFile(join(day, 'rollout-c.jsonl'), session('other', join(path, 'elsewhere'), { input_tokens: 9, cached_input_tokens: 0, output_tokens: 9 }));
    const old = join(day, 'rollout-old.jsonl');
    await writeFile(old, session('old', target, { input_tokens: 7, cached_input_tokens: 0, output_tokens: 7 }));
    const since = Date.now() - 60000;
    await utimes(old, new Date(since - 3600000), new Date(since - 3600000));
    const result = await sweepCodexSessions({ codexHome, cwd: target, since });
    assert.deepEqual(result.sessions.map(item => item.id).sort(), ['main', 'sub']);
    assert.equal(result.sessions[0].model, 'model-x');
    assert.equal(result.usage.input_total, 1500);
    assert.equal(result.usage.reasoning, 50);
    assert.equal(result.total_tokens, 1650);
  }, 'gems-harness-sweep');
});

test('computes quantiles and Wilson intervals for the report', () => {
  assert.equal(quantile([4, 1, 3, 2], 0.5), 2.5);
  assert.equal(quantile([], 0.5), null);
  const [low, high] = wilson(8, 10);
  assert.ok(low > 0.49 && low < 0.5);
  assert.ok(high > 0.94 && high < 0.95);
  assert.equal(wilson(0, 0), null);
});
