import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import yaml from 'js-yaml';
import { installGems } from '../../src/cli/commands/gems-install.js';
import { Migration } from '../../src/gems/migration.js';
import { withSandbox } from '../helpers/sandbox.js';

const node = process.execPath;
const orchestrator = 'gems-orchestrator';
const lead = 'gems-godot-gdscript-lead';

// A stand-in parser: a script containing "BROKEN" fails like a GDScript parse error.
const parser = [node, '-e', 'const t=require("node:fs").readFileSync(process.argv[1],"utf8");if(t.includes("BROKEN")){console.error("SCRIPT ERROR: Parse Error: Unexpected token in "+process.argv[1]);process.exit(1)}', '{file}'];
// A stand-in smoke run: the first room must load its scene.
const smoke = [node, '-e', 'const fs=require("node:fs");if(!fs.existsSync("scenes/first.tscn")){console.error("AssertionError: expected the first room to load");process.exit(1)}'];

const environment = {
  kind: 'environment',
  tools: [{ id: 'engine', command: [node], version_args: ['--version'] }],
  checks: [
    { id: 'parse', kind: 'quick', command: parser, extensions: ['.gd'], per_file: true },
    { id: 'first-room', kind: 'smoke', command: smoke },
    { id: 'release', kind: 'build', command: [node, '-e', ''] },
    { id: 'scenario', kind: 'test', command: [node, '-e', ''] }
  ]
};

const plan = playableUses => ({
  kind: 'plan', revision: 'r1', strategy: 'Port the first room.',
  playable_validation_unit: 'first', final_validation_unit: 'delivery',
  content_mappings: [{ source_id: 'hero', unit_id: 'first', mode: 'copy', target: 'assets/hero.png', criterion_id: 'hero-preserved' }],
  units: [
    {
      id: 'first', depends_on: [], paths: ['assets/hero.png', 'scripts/hero.gd', 'scenes/first.tscn'],
      technical_checks: [{ id: 'playable', kind: 'playable-observation', procedure: 'Load the first room headless', uses: playableUses }]
    },
    {
      id: 'delivery', depends_on: ['first'], paths: [],
      technical_checks: [
        { id: 'build', kind: 'build', procedure: 'Export', uses: 'release' },
        { id: 'smoke', kind: 'test', procedure: 'Run the scenario', uses: 'scenario' }
      ]
    }
  ],
  criteria: [{ id: 'hero-preserved', phase: 'verification', scenario: 'Start', method: 'Compare bytes', expected: 'Same sprite', required: true, tolerance: null }]
});

async function inImplementation(root, playableUses = 'first-room') {
  const destination = join(root, 'destination');
  const source = join(root, 'source');
  await mkdir(join(source, 'art'), { recursive: true });
  await mkdir(destination);
  await writeFile(join(source, 'art', 'hero.png'), 'hero sprite bytes');
  await writeFile(join(destination, 'project.godot'), 'config_version=5\n');
  await installGems({ yes: true, ide: 'none' }, destination);
  // Content verification has its own tests; these focus on the environment and validation levels.
  const configPath = join(destination, '_gems', '_config', 'project-config.yaml');
  const config = yaml.load(await readFile(configPath, 'utf8'));
  delete config.content_policy;
  await writeFile(configPath, yaml.dump(config));
  const put = async (name, value) => {
    const path = join(destination, '_gems-output', name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  await put('migration-setup.json', {
    kind: 'setup', source_path: '../source', source_engine: 'gamemaker-2026', source_version: '2024.13',
    target_engine: 'godot-4', target_version: '4.3', platform: 'Windows desktop'
  });
  await put('migration-diagnosis.json', {
    kind: 'diagnosis', source_revision: 's1', inventory: ['spr_hero'],
    authored_content: [{ id: 'hero', kind: 'asset', path: 'art/hero.png', sha256: createHash('sha256').update('hero sprite bytes').digest('hex') }],
    reference_scenarios: ['Start the first room'], coverage: [{ item: 'Hero', status: 'supported', notes: 'PNG' }], blockers: []
  });
  await put('migration-environment.json', environment);
  const migration = await Migration.load(destination);
  assert.equal((await migration.checkEnvironment(orchestrator)).passed, true);
  await migration.advance(orchestrator);
  await put('migration-plan.json', plan(playableUses));
  const approval = await migration.approve('r1', 'developer', (await migration.reviewPlan()).digest);
  assert.equal(approval.validation_policy, 'incremental');
  await migration.advance(orchestrator);
  return { destination, source, put, migration };
}

const write = async (root, name, content) => {
  await mkdir(dirname(join(root, name)), { recursive: true });
  await writeFile(join(root, name), content);
};

test('catches broken references and parse errors inside the unit, with cached reruns', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, source, put, migration } = await inImplementation(path);
    const attempt = await migration.start('first', lead);
    await mkdir(join(destination, 'assets'), { recursive: true });
    await copyFile(join(source, 'art', 'hero.png'), join(destination, 'assets', 'hero.png'));
    await write(destination, 'scripts/hero.gd', 'extends Node2D\nBROKEN\n');
    await write(destination, 'scenes/first.tscn', '[gd_scene format=3]\n[ext_resource type="Texture2D" path="res://assets/heroo.png" id="1"]\n');

    const failed = await migration.quickCheck(lead);
    assert.equal(failed.passed, false);
    assert.deepEqual(failed.issues.map(issue => issue.rule).sort(), ['compile', 'godot-ext-resource']);
    assert.match(failed.issues.find(issue => issue.rule === 'compile').message, /Parse Error/);

    const run = await migration.runCheck(attempt.id, 'playable', lead);
    assert.equal(run.outcome, 'passed');
    await put(`attempts/${attempt.id}.json`, {
      kind: 'implementation', attempt_id: attempt.id, plan_revision: 'r1', unit_id: 'first', outcome: 'passed',
      candidate_revision: 'c1', technical_checks: [{ id: 'playable', procedure: 'Load', outcome: 'passed' }]
    });
    await assert.rejects(migration.finish(attempt.id, lead), /Quick checks failed for first:\nscenes\/first\.tscn:2: References a missing file: res:\/\/assets\/heroo\.png/);

    await write(destination, 'scripts/hero.gd', 'extends Node2D\n');
    await write(destination, 'scenes/first.tscn', '[gd_scene format=3]\n[ext_resource type="Texture2D" path="res://assets/hero.png" id="1"]\n');
    const fixed = await migration.quickCheck(lead);
    assert.equal(fixed.passed, true);
    assert.equal(fixed.commands_run, 1);
    const again = await migration.quickCheck(lead, ['scripts/hero.gd']);
    assert.deepEqual([again.commands_run, again.commands_cached], [0, 1]);

    await assert.rejects(migration.finish(attempt.id, lead), /Files changed after the playable smoke run/);
    assert.equal((await migration.runCheck(attempt.id, 'playable', lead)).outcome, 'passed');
    assert.equal((await migration.finish(attempt.id, lead)).status, 'passed');
    const checks = (await migration.history()).filter(event => event.type === 'quick-check');
    assert.deepEqual(checks.map(event => [event.trigger, event.passed]), [
      ['command', false], ['finish', false], ['command', true], ['command', true]
    ]);
  }, 'gems-quick');
});

test('runs the playable smoke check without approval, within its budget', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, source, put, migration } = await inImplementation(path);
    const attempt = await migration.start('first', lead);
    await mkdir(join(destination, 'assets'), { recursive: true });
    await copyFile(join(source, 'art', 'hero.png'), join(destination, 'assets', 'hero.png'));
    await write(destination, 'scripts/hero.gd', 'extends Node2D\n');

    const first = await migration.runCheck(attempt.id, 'playable', lead);
    assert.equal(first.outcome, 'failed');
    assert.equal(first.kind, 'playable-observation');
    assert.equal(first.failure_class, 'test');
    await put(`attempts/${attempt.id}.json`, {
      kind: 'implementation', attempt_id: attempt.id, plan_revision: 'r1', unit_id: 'first', outcome: 'passed',
      candidate_revision: 'c1', technical_checks: [{ id: 'playable', procedure: 'Load', outcome: 'passed' }]
    });
    await assert.rejects(migration.finish(attempt.id, lead), /Validation checks need evidence: playable/);
    await assert.rejects(migration.runCheck(attempt.id, 'playable', 'gems-godot-architect'), /belongs to gems-godot-gdscript-lead/);

    assert.equal((await migration.runCheck(attempt.id, 'playable', lead)).outcome, 'failed');
    await write(destination, 'scenes/first.tscn', '[gd_scene format=3]\n');
    assert.equal((await migration.runCheck(attempt.id, 'playable', lead)).outcome, 'passed');
    await assert.rejects(migration.runCheck(attempt.id, 'playable', lead), /smoke budget \(3 runs\) is used up/);
    assert.equal((await migration.finish(attempt.id, lead)).status, 'passed');
  }, 'gems-smoke');
});

test('requires a smoke environment check for an executable playable observation', async () => {
  await withSandbox(async ({ path }) => {
    await assert.rejects(inImplementation(path, 'release'), /must be a smoke check/);
  }, 'gems-smoke-plan');
});
