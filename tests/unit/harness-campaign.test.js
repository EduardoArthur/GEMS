import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { campaignLog, runSchedule, shuffle, writeSchedule } from '../../research/harness/lib/campaign.js';
import { withSandbox } from '../helpers/sandbox.js';

async function writeSpec(directory, id, repetitions) {
  const file = join(directory, `${id}.json`);
  await writeFile(file, JSON.stringify({
    id, repetitions, gems: { path: '.' }, agent: { runtime: 'scripted' },
    source: { path: 'source', engine: 'gamemaker-2026', version: '2024.13' },
    target: { engine: 'godot-4', version: '4.3', platform: 'Windows desktop' }
  }));
  return file;
}

test('shuffles reproducibly from a seed', () => {
  const items = Array.from({ length: 10 }, (_, index) => index);
  const first = shuffle(items, 7);
  assert.deepEqual(shuffle(items, 7), first);
  assert.notDeepEqual(shuffle(items, 8), first);
  assert.deepEqual([...first].sort((a, b) => a - b), items);
  assert.deepEqual(items, Array.from({ length: 10 }, (_, index) => index));
});

test('writes a seeded schedule that depends on the set of specifications, not their order', async () => {
  await withSandbox(async ({ path }) => {
    const a = await writeSpec(path, 'cell-A', 3);
    const b = await writeSpec(path, 'cell-F', 2);
    const { schedule } = await writeSchedule([a, b], { seed: 42, out: join(path, 'one.json') });
    const { schedule: reversed } = await writeSchedule([b, a], { seed: 42, out: join(path, 'two.json') });
    assert.deepEqual(reversed.entries, schedule.entries);
    assert.equal(schedule.seed, 42);
    assert.deepEqual(schedule.entries.map(entry => entry.order), [1, 2, 3, 4, 5]);
    assert.deepEqual(schedule.entries.map(entry => `${entry.experiment}#${entry.repetition}`).sort(),
      ['cell-A#1', 'cell-A#2', 'cell-A#3', 'cell-F#1', 'cell-F#2']);
    assert.equal(schedule.entries[0].spec, schedule.entries[0].experiment === 'cell-A' ? 'cell-A.json' : 'cell-F.json');
    assert.match(schedule.entries[0].spec_digest, /^[0-9a-f]{64}$/);
    const { schedule: pilot } = await writeSchedule([a, b], { seed: 42, repetitions: 1, out: join(path, 'pilot.json') });
    assert.equal(pilot.entries.length, 2);
    await assert.rejects(writeSchedule([a, a], { seed: 1, out: join(path, 'x.json') }), /share the id cell-A/);
    await assert.rejects(writeSchedule([a], { out: join(path, 'x.json') }), /integer seed/);
  }, 'ge-ms-schedule');
});

test('runs a schedule in order, resumes after an interruption and records the repetition', async () => {
  await withSandbox(async ({ path }) => {
    const a = await writeSpec(path, 'cell-A', 3);
    const b = await writeSpec(path, 'cell-F', 2);
    const scheduleFile = join(path, 'schedule.json');
    const { schedule } = await writeSchedule([a, b], { seed: 3, out: scheduleFile });
    const calls = [];
    let failOnce = true;
    const run = async (spec, repetition, { campaign }) => {
      calls.push({ id: spec.id, repetition, campaign, outputDir: spec.outputDir });
      if (calls.length === 3 && failOnce) {
        failOnce = false;
        throw new Error('machine went to sleep');
      }
      return { run_id: `${spec.id}-r${repetition}`, outcome: { reason: 'completed', completed: true } };
    };

    await assert.rejects(runSchedule(scheduleFile, { run, log: () => {} }), /machine went to sleep/);
    const summary = await runSchedule(scheduleFile, { run, log: () => {} });
    assert.deepEqual([summary.total, summary.skipped, summary.ran, summary.repeated, summary.completed], [5, 2, 3, 1, 3]);
    assert.deepEqual(calls.map(call => `${call.id}#${call.repetition}`),
      [...schedule.entries.slice(0, 3), ...schedule.entries.slice(2)].map(entry => `${entry.experiment}#${entry.repetition}`));
    assert.deepEqual(calls[0].campaign, { schedule: 'schedule.json', schedule_id: calls[0].campaign.schedule_id, seed: 3, order: 1 });
    assert.equal(calls[0].outputDir, join(path, 'runs'));

    const events = (await readFile(campaignLog(scheduleFile), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(events.map(event => `${event.event}:${event.order}`),
      ['started:1', 'finished:1', 'started:2', 'finished:2', 'started:3', 'failed:3', 'started:3', 'finished:3', 'started:4', 'finished:4', 'started:5', 'finished:5']);
    assert.equal(events[6].repeat, 1);

    const again = await runSchedule(scheduleFile, { run, log: () => {} });
    assert.deepEqual([again.skipped, again.ran], [5, 0]);
    await assert.rejects(runSchedule(scheduleFile, { run, outputDir: join(path, 'pilot'), log: () => {} }), /ran with output folder/);

    const pilotFile = join(path, 'pilot.json');
    await writeSchedule([a], { seed: 3, repetitions: 1, out: pilotFile });
    await runSchedule(pilotFile, { run, outputDir: join(path, 'pilot'), log: () => {} });
    assert.equal(calls.at(-1).outputDir, join(path, 'pilot'));

    const laterFile = join(path, 'later.json');
    await writeSchedule([b], { seed: 3, out: laterFile });
    await writeFile(b, (await readFile(b, 'utf8')).replace('"repetitions":2', '"repetitions":4'));
    await assert.rejects(runSchedule(laterFile, { run, log: () => {} }), /changed after the schedule was written/);
  }, 'ge-ms-campaign');
});
