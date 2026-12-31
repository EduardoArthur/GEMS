import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareTraces, flatten, parseTrace, runOracle } from '../../research/harness/lib/oracle.js';
import { withSandbox } from '../helpers/sandbox.js';

const lines = records => `${records.map(record => (typeof record === 'string' ? record : JSON.stringify(record))).join('\n')}\n`;

const source = lines([
  { step: 0, room: 'rm_level1', score: 0, snake: [{ x: 64, y: 64 }], timer: 12 },
  { step: 1, room: 'rm_level1', score: 0, snake: [{ x: 80, y: 64 }], timer: 11 },
  { step: 2, room: 'rm_level1', score: 10, snake: [{ x: 96, y: 64 }], timer: 10 },
  { step: 3, room: 'rm_level1', score: 10, snake: [{ x: 112, y: 64 }], timer: 9 }
]);

test('flattens nested state into dot paths', () => {
  assert.deepEqual(flatten({ room: 'a', snake: [{ x: 1 }, { x: 2 }], empty: {} }), { room: 'a', 'snake.0.x': 1, 'snake.1.x': 2, empty: {} });
});

test('compares a target trace with the source, step by step, with ignore, tolerance and alias rules', () => {
  const target = lines([
    { step: 0, room: 'level1', score: 0, snake: [{ x: 64, y: 64 }], timer: 99 },
    { step: 1, room: 'level1', score: 0, snake: [{ x: 80.4, y: 64 }] },
    { step: 2, room: 'level1', score: 0, snake: [{ x: 96, y: 64 }] },
    { step: 4, room: 'level1', score: 20, snake: [{ x: 128, y: 64 }] },
    '{"step": 5, "room": "lev'
  ]);
  const config = { ignore: ['timer'], tolerance: { 'snake.*.x': 0.5 }, aliases: { room: { rm_level1: 'level1' } } };
  const result = compareTraces(source, target, config);
  assert.deepEqual(
    [result.steps, result.matched_steps, result.agreement, result.fields, result.matched_fields, result.field_agreement],
    [4, 2, 0.5, 16, 11, 11 / 16]
  );
  assert.deepEqual([result.missing_steps, result.extra_steps, result.invalid_target_lines], [1, 1, 1]);
  assert.deepEqual(result.first_divergence, { step: 2, path: 'score', source: 10, target: 0 });
  assert.deepEqual(result.divergences[1], { step: 3, path: null, source: null, target: '(missing step)' });

  // Without the rules, the room names and the 0.4 px offset count as divergences.
  assert.equal(compareTraces(source, target).matched_steps, 0);
  // `**` reaches every numeric path.
  assert.equal(compareTraces(source, target, { ignore: ['timer', 'score'], tolerance: { '**': 1 }, aliases: { room: { rm_level1: 'level1' } } }).matched_steps, 3);
});

test('keeps the source trace strict', () => {
  assert.throws(() => parseTrace(lines([{ step: 0 }, { step: 0 }]), { name: 'source trace' }), /source trace line 2/);
  assert.throws(() => parseTrace(lines([{ score: 1 }])), /integer "step"/);
  assert.throws(() => compareTraces('\n', lines([{ step: 0 }])), /no steps/);
  assert.equal(parseTrace(lines([{ step: 0 }, 'not json']), { lenient: true }).invalid, 1);
});

test('runs the trace command in the target folder and scores a missing trace as zero', async () => {
  await withSandbox(async ({ path }) => {
    const target = join(path, 'target');
    await mkdir(target, { recursive: true });
    const sourceTrace = join(path, 'source-trace.jsonl');
    await writeFile(sourceTrace, source);
    const write = `require('fs').writeFileSync(process.argv[1], ${JSON.stringify(source.replace(/rm_level1/g, 'level1'))})`;
    const result = await runOracle({
      sourceTrace, targetTrace: 'trace/state.jsonl',
      command: [process.execPath, '-e', `require('fs').mkdirSync('trace');${write}`, '{trace}'],
      config: { ignore: ['timer'], aliases: { room: { rm_level1: 'level1' } } }
    }, { targetDir: target });
    assert.equal(result.command.exit_code, 0);
    assert.equal(result.target_trace, join(target, 'trace', 'state.jsonl'));
    assert.equal(result.agreement, 1);
    assert.match(result.source_digest, /^[0-9a-f]{64}$/);

    const missing = await runOracle({ sourceTrace, targetTrace: 'nothing.jsonl', command: [process.execPath, '-e', 'process.exit(3)'] }, { targetDir: target });
    assert.deepEqual([missing.agreement, missing.steps, missing.command.exit_code, missing.error], [0, 4, 3, 'The target trace was not written.']);
  }, 'ge-ms-oracle');
});
