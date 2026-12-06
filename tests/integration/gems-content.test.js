import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { installGems } from '../../src/cli/commands/gems-install.js';
import { Migration } from '../../src/gems/migration.js';
import { withSandbox } from '../helpers/sandbox.js';

const node = process.execPath;
const orchestrator = 'gems-orchestrator';
const lead = 'gems-godot-gdscript-lead';
const sha = value => createHash('sha256').update(value).digest('hex');

async function write(root, name, content) {
  await mkdir(dirname(join(root, name)), { recursive: true });
  await writeFile(join(root, name), content);
}

const scene = references => ['[gd_scene format=3]', ...references.map((path, index) =>
  `[ext_resource type="Resource" path="res://${path}" id="${index + 1}"]`), ''].join('\n');

const plan = {
  kind: 'plan', revision: 'r1', strategy: 'Port the first room with its sprite and sound.',
  playable_validation_unit: 'first', final_validation_unit: 'delivery',
  content_mappings: [
    { source_id: 'sprites-spr-hero-hero-png', unit_id: 'first', mode: 'copy', target: 'assets/hero.png', criterion_id: 'originals' },
    { source_id: 'sounds-snd-eat-eat-wav', unit_id: 'first', mode: 'copy', target: 'assets/eat.wav', criterion_id: 'originals' }
  ],
  units: [
    {
      id: 'first', depends_on: [], paths: ['assets/hero.png', 'assets/eat.wav', 'scenes/first.tscn'],
      technical_checks: [{ id: 'playable', kind: 'playable-observation', procedure: 'Developer plays the first room' }]
    },
    {
      id: 'delivery', depends_on: ['first'], paths: [],
      technical_checks: [
        { id: 'build', kind: 'build', procedure: 'Export', uses: 'release' },
        { id: 'smoke', kind: 'test', procedure: 'Scenario', uses: 'scenario' }
      ]
    }
  ],
  criteria: [{ id: 'originals', phase: 'verification', scenario: 'Start the first room', method: 'Content report', expected: 'Originals used', required: true, tolerance: null }]
};

async function setup(root) {
  const destination = join(root, 'destination');
  const source = join(root, 'source');
  await write(source, 'Game.yyp', '{"resources":[],}');
  await write(source, 'sprites/spr_hero/hero.png', 'hero sprite');
  await write(source, 'sounds/snd_eat/eat.wav', 'eat sound');
  await write(source, 'rooms/rm_two/rm_two.yy', '{"layers":[],}');
  await write(destination, 'project.godot', 'config_version=5\n');
  await write(destination, 'icon.svg', '<svg/>');
  await installGems({ yes: true, ide: 'none' }, destination);
  const put = (name, value) => write(join(destination, '_gems-output'), name, typeof value === 'string' ? value : JSON.stringify(value));
  await put('migration-setup.json', {
    kind: 'setup', source_path: '../source', source_engine: 'gamemaker-2026', source_version: '2024.13',
    target_engine: 'godot-4', target_version: '4.3', platform: 'Windows desktop'
  });
  await put('migration-environment.json', {
    kind: 'environment', tools: [{ id: 'engine', command: [node], version_args: ['--version'] }],
    checks: [{ id: 'release', kind: 'build', command: [node, '-e', ''] }, { id: 'scenario', kind: 'test', command: [node, '-e', ''] }]
  });
  const migration = await Migration.load(destination);
  await migration.checkEnvironment(orchestrator);
  return { destination, source, put, migration };
}

const diagnosis = extra => ({
  kind: 'diagnosis', source_revision: 'scan', inventory: ['first room'], reference_scenarios: ['Start the first room'],
  coverage: [{ item: 'Sprites and sounds', status: 'supported', notes: 'Portable files' }], blockers: [], ...extra
});

async function implementFirst({ destination, put, migration }, references, transfer = true) {
  const attempt = await migration.start('first', lead);
  if (transfer) assert.deepEqual((await migration.transferAssets(lead)).counts, { copied: 2 });
  await write(destination, 'scenes/first.tscn', scene(references));
  await put(`observations/${attempt.id}.txt`, 'Developer played the first room.');
  await put(`attempts/${attempt.id}.json`, {
    kind: 'implementation', attempt_id: attempt.id, plan_revision: 'r1', unit_id: 'first', outcome: 'passed', candidate_revision: 'c1',
    technical_checks: [{ id: 'playable', procedure: 'Play', outcome: 'passed', evidence: [`observations/${attempt.id}.txt`] }]
  });
  return attempt;
}

async function deliver({ put, migration }) {
  const attempt = await migration.start('delivery', lead);
  await migration.approveValidation(attempt.id, 'developer', (await migration.reviewValidation(attempt.id)).digest);
  for (const check of ['build', 'smoke']) assert.equal((await migration.runCheck(attempt.id, check, lead)).outcome, 'passed');
  await put(`attempts/${attempt.id}.json`, {
    kind: 'implementation', attempt_id: attempt.id, plan_revision: 'r1', unit_id: 'delivery', outcome: 'passed', candidate_revision: 'c2',
    technical_checks: [{ id: 'build', procedure: 'b', outcome: 'passed' }, { id: 'smoke', procedure: 's', outcome: 'passed' }]
  });
  return migration.finish(attempt.id, lead);
}

test('takes authored content from the source scan and requires every item to be in scope or excluded', async () => {
  await withSandbox(async ({ path }) => {
    const { put, migration } = await setup(path);
    await put('migration-diagnosis.json', diagnosis());
    assert.match((await migration.validate()).blockers.join(), /Run gems source scan/);
    const scan = await migration.scanSource('gems-source-analyst');
    assert.deepEqual(scan.kinds, { asset: 2, map: 1 });
    assert.equal((await migration.validate()).passed, true);

    await put('migration-diagnosis.json', diagnosis({
      authored_content: [{ id: 'sprites-spr-hero-hero-png', kind: 'asset', path: 'sprites/spr_hero/hero.png', sha256: sha('hero sprite') }]
    }));
    assert.match((await migration.validate()).blockers.join(), /neither in authored_content nor in excluded_content: rooms-rm-two-rm-two-yy, sounds-snd-eat-eat-wav/);
    await put('migration-diagnosis.json', diagnosis({
      authored_content: [{ id: 'sprites-spr-hero-hero-png', kind: 'asset', path: 'sprites/spr_hero/hero.png', sha256: sha('another sprite') }]
    }));
    assert.match((await migration.validate()).blockers.join(), /does not match the scanned source file sprites\/spr_hero\/hero\.png/);
    await put('migration-diagnosis.json', diagnosis({ excluded_content: [{ id: 'nope', reason: 'x' }] }));
    assert.match((await migration.validate()).blockers.join(), /Unknown excluded content: nope/);
  }, 'gems-content-scope');
});

test('rejects new media at unit finish and unused originals before verification', async () => {
  await withSandbox(async ({ path }) => {
    const context = await setup(path);
    const { destination, put, migration } = context;
    await put('migration-diagnosis.json', diagnosis({ excluded_content: [{ id: 'rooms-rm-two-rm-two-yy', reason: 'The second room is outside this migration.' }] }));
    await migration.scanSource('gems-source-analyst');
    await migration.advance(orchestrator);
    await put('migration-plan.json', plan);
    assert.equal((await migration.approve('r1', 'developer', (await migration.reviewPlan()).digest)).content_policy, 'verified');
    await migration.advance(orchestrator);

    await assert.rejects(migration.transferAssets(lead), /Open the attempt/);
    const first = await implementFirst(context, ['assets/hero.png', 'assets/drawn.png']);
    await write(destination, 'assets/drawn.png', 'a sprite the agent drew');
    await assert.rejects(migration.finish(first.id, lead), /New media that is not an original: assets\/drawn\.png/);
    await rm(join(destination, 'assets', 'drawn.png'));
    await write(destination, 'scenes/first.tscn', scene(['assets/hero.png']));
    assert.equal((await migration.finish(first.id, lead)).status, 'passed');
    assert.equal((await deliver(context)).status, 'passed');

    assert.match((await migration.validate()).blockers.join(), /copied but nothing uses it: assets\/eat\.wav/);
    const check = await migration.contentCheck(orchestrator);
    assert.equal(check.passed, false);
    assert.deepEqual([check.in_scope, check.excluded, check.bound, check.unbound], [2, 1, 1, 1]);
    await access(join(destination, '_gems-output', 'content-report.json'));

    const fix = await implementFirst(context, ['assets/hero.png', 'assets/eat.wav'], false);
    assert.equal((await migration.finish(fix.id, lead)).status, 'passed');
    assert.equal((await deliver(context)).status, 'passed');
    assert.equal((await migration.advance(orchestrator)).next, 'verification');
    const { state } = await migration.state.current();
    assert.deepEqual([state.content_report.arr, state.content_report.new_media, state.content_report.unbound], [1, 0, 0]);
    const events = (await migration.history()).map(event => event.type);
    assert.ok(events.includes('assets-transferred') && events.includes('content-checked') && events.includes('source-scanned'));
    const report = JSON.parse(await readFile(join(destination, '_gems-output', 'content-report.json'), 'utf8'));
    assert.equal(report.unbound, 1);
  }, 'gems-content-flow');
});

test('names the next action from the recorded state', async () => {
  await withSandbox(async ({ path }) => {
    const { put, migration } = await setup(path);
    assert.deepEqual((await migration.next()).cli, ['gems source scan']);
    await migration.scanSource('gems-source-analyst');
    const diagnose = await migration.next();
    assert.deepEqual([diagnose.agent, diagnose.capability], ['gems-source-analyst', 'diagnose-behavior']);
    await put('migration-diagnosis.json', diagnosis({ excluded_content: [{ id: 'rooms-rm-two-rm-two-yy', reason: 'Out of scope.' }] }));
    const handoff = await migration.next();
    assert.deepEqual([handoff.waits_for_developer, handoff.cli[1]], [true, 'gems advance --phase diagnosis --actor gems-orchestrator']);
    await migration.advance(orchestrator);
    assert.equal((await migration.next()).agent, 'gems-migration-planner');
    await put('migration-plan.json', plan);
    assert.equal((await migration.next()).command, '*review');
    await migration.approve('r1', 'developer', (await migration.reviewPlan()).digest);
    await migration.advance(orchestrator);
    const start = await migration.next();
    assert.deepEqual([start.agent, start.unit], [lead, 'first']);
  }, 'gems-next');
});
