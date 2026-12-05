import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeReport } from '../../research/harness/lib/report.js';
import { runOnce } from '../../research/harness/lib/run.js';
import { loadSpec } from '../../research/harness/lib/spec.js';
import { withSandbox } from '../helpers/sandbox.js';

const repository = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const fixtures = join(repository, 'research', 'experiments', 'fixtures', 'mini-snake');

test('runs a scripted migration end to end and catches a missing executable before planning', { timeout: 300000 }, async () => {
  await withSandbox(async ({ path }) => {
    const specFile = join(path, 'spec.json');
    await writeFile(specFile, JSON.stringify({
      id: 'selftest', label: 'env-failure', outputDir: join(path, 'runs'), gems: { path: repository },
      source: { path: join(fixtures, 'source'), engine: 'gamemaker-2026', version: '2024.13' },
      target: { engine: 'godot-4', version: '4.3', platform: 'Windows desktop', template: join(fixtures, 'template') },
      agent: { runtime: 'scripted' }, scripted: { scenario: 'env-failure' }, budget: { maxTurns: 40 }
    }));
    const record = await runOnce(await loadSpec(specFile), 1, { log: () => {} });

    assert.equal(record.outcome.reason, 'completed');
    assert.equal(record.process.final_phase, 'complete');
    // The executable is in migration-environment.json, so gems env check catches it during setup.
    assert.equal(record.process.replans, 0);
    assert.equal(record.process.environment_checks_failed, 1);
    assert.deepEqual(record.process.check_failures, {});
    assert.deepEqual(record.process.attempts_by_unit, { 'first-playable': 1, delivery: 1 });
    assert.equal(record.process.plan_approvals, 1);
    assert.equal(record.tokens.turns.by_rule['accept-replan'], undefined);
    assert.ok(record.tokens.turns.total_tokens > 0);
    assert.deepEqual(record.tokens.turns.by_phase.planning.turns > 0, true);
    assert.equal(record.content.source_media, 3);
    assert.equal(record.content.arr_bytes, 1);
    assert.equal(record.content.new_media, 0);
    assert.deepEqual(record.source_integrity, { changed: [], added: [], removed: [] });
    assert.ok(record.destination.files_changed >= 4);

    const turns = (await readFile(join(record.workspace.run_dir, 'turns.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(turns[0].rule, 'init');
    assert.ok(turns.every(turn => turn.text && turn.usage));

    const report = await writeReport(join(path, 'runs'));
    assert.equal(report.runs, 1);
    const csv = await readFile(report.csv, 'utf8');
    assert.match(csv.split('\n')[1], /^selftest,env-failure,/);
    assert.match(await readFile(report.summary, 'utf8'), /\| env-failure \| — \| gamemaker-2026 2024\.13 → godot-4 4\.3 \| 1 \| 1\/1/);
  }, 'gems-harness-run');
});
