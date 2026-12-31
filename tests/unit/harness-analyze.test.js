import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { agreement, analysisMarkdown, analyze, extractFailures, parseCsv, writeMatrix } from '../../research/harness/lib/analyze.js';
import { findRuns, toCsv } from '../../research/harness/lib/report.js';
import { withSandbox } from '../helpers/sandbox.js';

function run(label, game, index, { turns, tokens, completed = true, history = [] }) {
  return {
    schema_version: 1, run_id: `${label}-${game}-${index}`, repetition: index,
    experiment: { id: 'exp', label, game }, route: { source: 'gamemaker-2026 2024', target: 'godot-4 4.3', platform: 'Windows' },
    environment: { gems: { sha: 'x', dirty: false }, agent: { runtime: 'codex', version: '1', model: 'm', effort: 'high' } },
    outcome: { reason: completed ? 'completed' : 'stalled', completed, final_phase: completed ? 'complete' : 'implementation' },
    tokens: { turns: { count: turns, total_tokens: tokens, usage: {}, by_rule: {}, cost_usd: null } },
    process: { replans: 0, plan_approvals: 1, attempts_started: 2, attempts_failed: 0, check_runs: 2, check_failures: {}, repair_blocks: 0, advance_blocked: 0, validation_approvals: 1 },
    content: { source_media: 3, arr_bytes: 1, arr_bound: 1, new_media: 0 }, source_integrity: { changed: [], added: [], removed: [] },
    destination: { files_changed: 4, insertions: 10 }, wall_ms: turns * 60000, history
  };
}

async function writeRuns(root, runs) {
  for (const item of runs) {
    const directory = join(root, item.experiment.label, item.run_id);
    await mkdir(directory, { recursive: true });
    const { history, oracle, ...record } = item;
    record.workspace = { run_dir: directory, target: join(directory, 'target') };
    await writeFile(join(directory, 'run.json'), JSON.stringify(record));
    if (oracle) await writeFile(join(directory, 'oracle.json'), JSON.stringify(oracle));
    if (history.length) {
      await mkdir(join(directory, 'target', '_ge-ms', '_state', 'history'), { recursive: true });
      for (const entry of history) {
        await writeFile(join(directory, 'target', '_ge-ms', '_state', 'history', `${String(entry.sequence).padStart(12, '0')}.json`), JSON.stringify({ schema_version: 1, state: { phase: entry.phase }, ...entry }));
      }
      await writeFile(join(directory, 'turns.jsonl'), `${JSON.stringify({ turn: 1, started_at: '2026-12-05T10:00:00Z', text: 'The build failed on templates.' })}\n`);
    }
  }
}

test('compares two configurations with medians, intervals, effect sizes and adjusted p-values', async () => {
  await withSandbox(async ({ path }) => {
    const runs = [];
    for (const game of ['snake', 'platformer']) {
      for (let index = 1; index <= 5; index++) {
        runs.push(run('A', game, index, { turns: 20 + index, tokens: 900000 + index * 1000 }));
        runs.push(run('F', game, index, { turns: 10 + index, tokens: 500000 + index * 1000, completed: index !== 5 }));
      }
    }
    await writeRuns(path, runs);
    const result = await analyze(path, { baseline: 'A', treatment: 'F' });
    assert.equal(result.cells.length, 2);
    assert.deepEqual([result.success.baseline, result.success.treatment], [[10, 10], [8, 10]]);
    const turns = result.metrics.find(metric => metric.name === 'turns');
    assert.deepEqual(turns.n, [10, 10]);
    assert.deepEqual([turns.baseline[1], turns.treatment[1]], [23, 13]);
    assert.equal(turns.difference.difference, -10);
    assert.deepEqual(turns.cliff, { delta: -1, magnitude: 'large' });
    assert.ok(turns.pooled.p < 0.001);
    assert.ok(turns.pooled.p_holm >= turns.pooled.p);
    assert.equal(turns.cells.n, 2);
    assert.equal(result.metrics.find(metric => metric.name === 'gems_symbol_coverage').available, false);
    const markdown = analysisMarkdown(result);
    assert.match(markdown, /^# F versus A/);
    assert.match(markdown, /\| turns \| lower \| 10\/10 \| 23 \[22–24\] \| 13 \[12–14\] \| -10 /);
    await assert.rejects(analyze(path, { baseline: 'A', treatment: 'Z' }), /found 10 for A and 0 for Z/);
  }, 'ge-ms-analyze');
});

test('compares only the cells both configurations measured', async () => {
  await withSandbox(async ({ path }) => {
    const runs = [];
    for (let index = 1; index <= 3; index++) {
      runs.push(run('A', 'small', index, { turns: 10, tokens: 100 + index }), run('F', 'small', index, { turns: 10, tokens: 100 + index }));
      // Only F ran the huge game, and only A has its oracle in the medium one.
      runs.push(run('F', 'huge', index, { turns: 90, tokens: 100000 + index, completed: false }));
      runs.push({ ...run('A', 'medium', index, { turns: 20, tokens: 500 }), oracle: { agreement: 0.2 } }, run('F', 'medium', index, { turns: 20, tokens: 500 }));
    }
    await writeRuns(path, runs);
    const result = await analyze(path, { baseline: 'A', treatment: 'F' });
    const metric = name => result.metrics.find(item => item.name === name);
    assert.deepEqual([result.cells.length, result.left_out], [2, 3]);
    assert.deepEqual([metric('tokens_total').n, metric('tokens_total').difference.difference, metric('tokens_total').cliff.delta], [[6, 6], 0, 0]);
    assert.deepEqual([result.success.baseline, result.success.treatment], [[6, 6], [6, 6]]);
    assert.equal(metric('oracle_agreement').available, false);
    assert.match(analysisMarkdown(result), /3 run\(s\) left out/);

    await writeRuns(path, [run('Z', 'other', 1, { turns: 1, tokens: 1 })]);
    await assert.rejects(analyze(path, { baseline: 'A', treatment: 'Z' }), /no game and route in common/);
  }, 'ge-ms-analyze-cells');
});

test('reads oracle agreement and campaign order from the run folders', async () => {
  await withSandbox(async ({ path }) => {
    const runs = [];
    for (let index = 1; index <= 5; index++) {
      runs.push({ ...run('A', 'snake', index, { turns: 20, tokens: 1 }), campaign: { order: index * 2 }, oracle: { agreement: 0.5 + index / 100, field_agreement: 0.9 } });
      const completed = index !== 5;
      runs.push({ ...run('F', 'snake', index, { turns: 10, tokens: 1, completed }), campaign: { order: index * 2 - 1 }, oracle: completed ? { agreement: 1, field_agreement: 1 } : undefined });
    }
    await writeRuns(path, runs);
    const oracle = (await analyze(path, { baseline: 'A', treatment: 'F' })).metrics.find(metric => metric.name === 'oracle_agreement');
    assert.deepEqual([oracle.available, oracle.n, oracle.cliff.delta], [true, [5, 4], 1]);
    const rows = parseCsv(toCsv(await findRuns(path)));
    const first = rows.find(row => row.run_id === 'A-snake-1');
    assert.deepEqual([first.oracle_agreement, first.oracle_field_agreement, first.campaign_order], ['0.5100', '0.9000', '2']);
    assert.equal(rows.find(row => row.run_id === 'F-snake-5').oracle_agreement, '');
  }, 'ge-ms-analyze-oracle');
});

test('writes one ablation specification per configuration with re-anchored paths', async () => {
  await withSandbox(async ({ path }) => {
    await mkdir(join(path, 'experiments', 'matrix'), { recursive: true });
    const template = join(path, 'experiments', 'scenario.json');
    await writeFile(template, JSON.stringify({
      id: 'scenario', label: 'x', game: 'mini', gems: { path: '../..' }, agent: { runtime: 'scripted' }, scripted: { scenario: 'env-failure' },
      source: { path: 'fixtures/source' }, target: { template: 'fixtures/template' }
    }));
    const configs = join(path, 'experiments', 'configs.json');
    await writeFile(configs, JSON.stringify([{ label: 'A', ref: 'aaa' }, { label: 'B', ref: 'bbb' }]));
    const files = await writeMatrix(template, configs, join(path, 'experiments', 'matrix'));
    assert.equal(files.length, 2);
    const spec = JSON.parse(await readFile(files[1], 'utf8'));
    assert.deepEqual([spec.id, spec.label, spec.game, spec.gems, spec.source.path, spec.target.template, spec.outputDir],
      ['scenario-B', 'B', 'mini/env-failure', { ref: 'bbb' }, '../fixtures/source', '../fixtures/template', 'runs']);
  }, 'ge-ms-matrix');
});

test('extracts failures for coding and measures agreement between coders', async () => {
  await withSandbox(async ({ path }) => {
    await writeRuns(path, [run('A', 'snake', 1, {
      turns: 3, tokens: 1,
      history: [
        { sequence: 5, type: 'technical-check-finished', phase: 'implementation', timestamp: '2026-12-05T10:01:00Z', check: { check_id: 'build', outcome: 'failed', failure_class: 'environment', signature: 'abc', summary: ['ERROR: No export template found, "quoted"'] } },
        { sequence: 6, type: 'replanned', phase: 'implementation', timestamp: '2026-12-05T10:02:00Z', reason: 'Fix the export command' },
        { sequence: 7, type: 'quick-check', phase: 'implementation', timestamp: '2026-12-05T10:03:00Z', passed: true }
      ]
    })]);
    const { csv } = await extractFailures(path);
    const rows = parseCsv(csv);
    const blind = await extractFailures(path, { blind: true });
    const blindHeader = blind.csv.split('\n')[0];
    assert.ok(!blindHeader.includes('label') && !blindHeader.includes('route'));
    assert.deepEqual(parseCsv(blind.key).map(row => row.source_key).sort(), ['A-snake-1#5', 'A-snake-1#6']);
    assert.deepEqual(rows.map(row => [row.event_key, row.kind, row.failure_class]), [
      ['A-snake-1#5', 'check-failure', 'environment'], ['A-snake-1#6', 'replan', '']
    ]);
    assert.equal(rows[0].summary, 'ERROR: No export template found, "quoted"');
    assert.equal(rows[0].turn, '1');
    assert.match(rows[0].agent_excerpt, /build failed/);

    const header = 'event_key,mast_mode\n';
    const first = `${header}a,FM-1.3\nb,FM-3.2\nc,FM-1.3\nd,FM-3.2\n`;
    const second = `${header}a,FM-1.3\nb,FM-1.3\nc,FM-1.3\nd,FM-3.2\ne,FM-2.2\n`;
    const result = agreement(first, second, 'mast_mode');
    assert.deepEqual([result.items, result.kappa, result.disagreements], [4, 0.5, ['b']]);
  }, 'ge-ms-failures');
});
