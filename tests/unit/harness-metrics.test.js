import assert from 'node:assert/strict';
import { copyFile, mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { prepareGems } from '../../research/harness/lib/ge-ms-version.js';
import { compareManifests, contentMetrics, readHistory, summarizeHistory, summarizeTurns, sweepClaudeSessions, sweepCodexSessions } from '../../research/harness/lib/metrics.js';
import { quantile, wilson } from '../../research/harness/lib/report.js';
import { hashTree, targetCaches } from '../../research/harness/lib/workspace.js';
import { withSandbox, writeFiles } from '../helpers/sandbox.js';

const at = seconds => new Date(Date.UTC(2026, 11, 4, 12, 0, seconds)).toISOString();

test('derives process measures from the GE-MS history', () => {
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

// Usage counters as Codex writes them: every field present.
const codexTotals = (input, cached, output, reasoning) => ({
  input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning,
  cache_write_input_tokens: 0, total_tokens: input + output
});

test('runs and reads the builds from before the rename to GE-MS', async () => {
  await withSandbox(async ({ path }) => {
    await writeFiles(path, { 'bin/gems.js': '', 'node_modules/.keep': '', 'target/_gems/_state/history/000000000001.json': '{"type":"initialized"}' });
    assert.equal((await prepareGems({ path })).entry, join(path, 'bin', 'gems.js'));
    assert.deepEqual(await readHistory(join(path, 'target')), [{ type: 'initialized' }]);
    await writeFiles(path, { 'bin/ge-ms.js': '' });
    assert.equal((await prepareGems({ path })).entry, join(path, 'bin', 'ge-ms.js'));
  }, 'ge-ms-harness-old-build');
});

test('leaves out of the destination only the caches of its own engine', async () => {
  await withSandbox(async ({ path }) => {
    await writeFiles(path, { '.godot/a.png': 'a', 'Saved/drawn.png': 'b', 'Library/c.png': 'c', '_ge-ms/d.png': 'd', '_gems/e.png': 'e' });
    assert.deepEqual(Object.keys(await hashTree(path, targetCaches('godot-4'))), ['Library/c.png', 'Saved/drawn.png']);
    assert.deepEqual(Object.keys(await hashTree(path, targetCaches('unreal-5'))), ['.godot/a.png', 'Library/c.png']);
  }, 'ge-ms-harness-caches');
});

test('sweeps the Codex sessions of the run, counting a subagent\'s inherited context once', async () => {
  await withSandbox(async ({ path }) => {
    const codexHome = join(path, 'codex');
    const target = join(path, 'run', 'target');
    await mkdir(target, { recursive: true });
    const today = new Date();
    const two = value => String(value).padStart(2, '0');
    const day = join(codexHome, 'sessions', String(today.getUTCFullYear()), two(today.getUTCMonth() + 1), two(today.getUTCDate()));
    await mkdir(day, { recursive: true });
    const count = (total, last) => ({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } });
    const session = (meta, counts) => [
      { type: 'session_meta', payload: meta },
      { type: 'turn_context', payload: { model: 'model-x', effort: 'high' } },
      ...counts
    ].map(line => JSON.stringify(line)).join('\n');
    // The main session starts at zero: its usage is its final total.
    await writeFile(join(day, 'rollout-a.jsonl'), session({ id: 'main', cwd: target, thread_source: 'user' }, [
      count(codexTotals(400, 200, 40, 10), codexTotals(400, 200, 40, 10)),
      count(codexTotals(1000, 600, 100, 40), codexTotals(600, 400, 60, 30))
    ]));
    // A subagent starts from 300 inherited input tokens: only its own first turn (100) and the growth after it count.
    await writeFile(join(day, 'rollout-b.jsonl'), session({ id: 'sub', cwd: target, parent_thread_id: 'main', thread_source: 'guardian_review' }, [
      count(codexTotals(300, 0, 30, 5), codexTotals(100, 0, 10, 5)),
      count(codexTotals(500, 100, 50, 15), codexTotals(200, 100, 20, 10))
    ]));
    await writeFile(join(day, 'rollout-c.jsonl'), session({ id: 'other', cwd: join(path, 'elsewhere') }, [count(codexTotals(9, 0, 9, 0), codexTotals(9, 0, 9, 0))]));
    const old = join(day, 'rollout-old.jsonl');
    await writeFile(old, session({ id: 'old', cwd: target }, [count(codexTotals(7, 0, 7, 0), codexTotals(7, 0, 7, 0))]));
    const since = Date.now() - 60000;
    await utimes(old, new Date(since - 3600000), new Date(since - 3600000));
    const result = await sweepCodexSessions({ codexHome, cwd: target, since });
    assert.deepEqual(result.sessions.map(item => item.id).sort(), ['main', 'sub']);
    assert.equal(result.sessions.find(item => item.id === 'sub').parent_thread_id, 'main');
    assert.equal(result.sessions[0].model, 'model-x');
    assert.deepEqual(result.sessions.find(item => item.id === 'sub').usage, { input_total: 300, input_cached: 100, input_cache_write: 0, output: 30, reasoning: 15 });
    assert.equal(result.usage.input_total, 1300);
    assert.equal(result.usage.reasoning, 55);
    assert.equal(result.total_tokens, 1430);
    // A session with two logs, for example while Codex archives it, is counted once.
    await copyFile(join(day, 'rollout-b.jsonl'), join(day, 'rollout-b-copy.jsonl'));
    assert.equal((await sweepCodexSessions({ codexHome, cwd: target, since })).total_tokens, 1430);

    // Archived sessions are compressed with zstd; Node.js 22.15 and later read them natively.
    if (typeof zlib.zstdCompressSync === 'function') {
      await writeFile(join(day, 'rollout-d.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(session({ id: 'archived', cwd: target }, [
        count(codexTotals(50, 0, 5, 0), codexTotals(50, 0, 5, 0))
      ]))));
      const archived = await sweepCodexSessions({ codexHome, cwd: target, since });
      assert.equal(archived.sessions.find(item => item.id === 'archived').usage.input_total, 50);
      assert.equal(archived.total_tokens, 1485);
    }
  }, 'ge-ms-harness-sweep');
});

test('sweeps the Claude Code transcripts of the run with their subagents, counting each response once', async () => {
  await withSandbox(async ({ path }) => {
    const claudeHome = join(path, 'claude');
    const target = join(path, 'run', 'target');
    await mkdir(target, { recursive: true });
    const project = join(claudeHome, 'projects', 'run-target');
    const session = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
    await mkdir(join(project, session, 'subagents'), { recursive: true });
    const now = new Date().toISOString();
    const usage = (input, read, write, output, thinking) => ({
      input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output,
      output_tokens_details: { thinking_tokens: thinking }, iterations: [{ input_tokens: input, output_tokens: output }]
    });
    // One API response is split into one line per content block, with the same message id and usage.
    const response = (id, tokens, model = 'claude-model') => [0, 1, 2].map(block => ({
      type: 'assistant', sessionId: session, cwd: target, timestamp: now, requestId: `req-${id}`, uuid: `${id}-${block}`,
      message: { id, model, role: 'assistant', content: [{ type: 'text', text: '...' }], usage: tokens }
    }));
    const lines = events => events.map(event => JSON.stringify(event)).join('\n');
    await writeFile(join(project, `${session}.jsonl`), lines([
      { type: 'queue-operation', sessionId: session, timestamp: now },
      { type: 'user', sessionId: session, cwd: target, timestamp: now, message: { role: 'user', content: 'go' } },
      ...response('msg-1', usage(10, 1000, 200, 50, 20)),
      ...response('msg-2', usage(5, 1200, 0, 30, 0)),
      ...response('msg-synthetic', usage(0, 0, 0, 0, 0), '<synthetic>')
    ]));
    await writeFile(join(project, session, 'subagents', 'agent-a1.jsonl'), lines(
      response('msg-3', usage(8, 500, 100, 40, 10)).map(event => ({ ...event, isSidechain: true, agentId: 'a1' }))
    ));
    await writeFile(join(project, session, 'subagents', 'agent-a1.meta.json'), '{}');
    await writeFile(join(project, 'elsewhere.jsonl'), lines(response('msg-x', usage(9, 9, 9, 9, 0)).map(event => ({ ...event, cwd: join(path, 'other') }))));

    const result = await sweepClaudeSessions({ claudeHome, cwd: target, since: Date.now() - 60000 });
    assert.deepEqual(result.sessions.map(item => [item.id, item.subagents, item.responses]), [[session, 1, 3]]);
    assert.deepEqual(result.usage, { input_total: 3023, input_cached: 2700, input_cache_write: 300, output: 120, reasoning: 30 });
    assert.equal(result.total_tokens, 3143);
  }, 'ge-ms-harness-claude-sweep');
});

test('computes quantiles and Wilson intervals for the report', () => {
  assert.equal(quantile([4, 1, 3, 2], 0.5), 2.5);
  assert.equal(quantile([], 0.5), null);
  const [low, high] = wilson(8, 10);
  assert.ok(low > 0.49 && low < 0.5);
  assert.ok(high > 0.94 && high < 0.95);
  assert.equal(wilson(0, 0), null);
});
