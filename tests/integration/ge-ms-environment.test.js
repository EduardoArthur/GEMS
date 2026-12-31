import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { installGems } from '../../src/cli/commands/ge-ms-install.js';
import { Migration } from '../../src/ge-ms/migration/migration.js';
import { withSandbox, writeFiles } from '../helpers/sandbox.js';

const node = process.execPath;
const orchestrator = 'ge-ms-orchestrator';
const lead = 'ge-ms-godot-gdscript-lead';
const fail = message => [node, '-e', `console.error(${JSON.stringify(message)}); process.exit(1)`];

const environment = (checks = {}) => ({
  kind: 'environment',
  tools: [{ id: 'engine', command: [node], version_args: ['--version'], expected_version: process.version }],
  checks: [
    { id: 'project-load', kind: 'preflight', command: [node, '-e', ''] },
    { id: 'release', kind: 'build', command: checks.release ?? [node, '-e', 'require("node:fs").accessSync("scripts/hero.gd")'] },
    { id: 'scenario', kind: 'test', command: checks.scenario ?? [node, '-e', ''] }
  ]
});

const plan = (revision, testProcedure = 'Play the first room and compare the hero sprite') => ({
  kind: 'plan', revision, strategy: 'Port the first room with its original hero sprite.',
  playable_validation_unit: 'first', final_validation_unit: 'delivery',
  content_mappings: [{ source_id: 'art-hero-png', unit_id: 'first', mode: 'copy', target: 'assets/hero.png', criterion_id: 'hero-preserved' }],
  units: [
    {
      id: 'first', depends_on: [], paths: ['assets/hero.png', 'scripts/hero.gd'],
      technical_checks: [{ id: 'playable', kind: 'playable-observation', procedure: 'Play the first room in the editor' }]
    },
    {
      id: 'delivery', depends_on: ['first'], paths: [],
      technical_checks: [
        { id: 'build', kind: 'build', procedure: 'Export the release candidate', uses: 'release' },
        { id: 'smoke', kind: 'test', procedure: testProcedure, uses: 'scenario' }
      ]
    }
  ],
  criteria: [{
    id: 'hero-preserved', phase: 'verification', scenario: 'Start the first room', method: 'Compare the hero sprite bytes',
    expected: 'The original sprite is used', required: true, tolerance: null
  }]
});

async function migrationInDiagnosis(root) {
  const destination = join(root, 'destination');
  const source = join(root, 'source');
  await mkdir(join(source, 'art'), { recursive: true });
  await mkdir(destination);
  await writeFile(join(source, 'Game.yyp'), '{}\n');
  await writeFile(join(source, 'art', 'hero.png'), 'hero sprite bytes');
  await writeFile(join(destination, 'project.godot'), 'config_version=5\n');
  await installGems({ yes: true, ide: 'none' }, destination);
  const put = async (name, value) => {
    const path = join(destination, '_ge-ms-output', name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  await put('migration-setup.json', {
    kind: 'setup', source_path: '../source', source_engine: 'gamemaker-2026', source_version: '2024.13',
    target_engine: 'godot-4', target_version: '4.3', platform: 'Windows desktop'
  });
  await put('migration-diagnosis.json', {
    kind: 'diagnosis', source_revision: 'snapshot-1', inventory: ['rm_first', 'spr_hero'],
    reference_scenarios: ['Start the first room and see the hero'],
    coverage: [{ item: 'Hero sprite', status: 'supported', notes: 'Copied as PNG' }], blockers: []
  });
  const migration = await Migration.load(destination);
  await migration.scanSource('ge-ms-source-analyst');
  return { destination, source, put, migration };
}

async function readyForImplementation(root, environmentChecks) {
  const context = await migrationInDiagnosis(root);
  const { put, migration } = context;
  await put('migration-environment.json', environment(environmentChecks));
  assert.equal((await migration.checkEnvironment(orchestrator)).passed, true);
  assert.equal((await migration.advance(orchestrator)).next, 'planning');
  await put('migration-plan.json', plan('r1'));
  await migration.approve('r1', 'developer', (await migration.reviewPlan()).digest);
  assert.equal((await migration.advance(orchestrator)).next, 'implementation');
  return context;
}

async function implementUnit({ destination, put, migration }, unit, check, files) {
  const attempt = await migration.start(unit, lead);
  await writeFiles(destination, files);
  await put(`observations/${attempt.id}.txt`, 'The first room showed the original hero.');
  await put(`attempts/${attempt.id}.json`, {
    kind: 'implementation', attempt_id: attempt.id, plan_revision: attempt.plan_revision, unit_id: unit, outcome: 'passed',
    candidate_revision: 'c1', technical_checks: [{ id: check, procedure: 'Play', outcome: 'passed', evidence: [`observations/${attempt.id}.txt`] }]
  });
  await migration.finish(attempt.id, lead);
  return attempt;
}

const implementFirst = async context => implementUnit(context, 'first', 'playable', {
  'assets/hero.png': await readFile(join(context.source, 'art', 'hero.png')),
  'scripts/hero.gd': 'extends Node2D\nconst HERO = preload("res://assets/hero.png")\n'
});

async function runDelivery({ put, migration }, report) {
  const attempt = await migration.start('delivery', lead);
  const review = await migration.reviewValidation(attempt.id);
  await migration.approveValidation(attempt.id, 'developer', review.digest);
  const runs = [];
  for (const check of ['build', 'smoke']) {
    const run = await migration.runCheck(attempt.id, check, lead);
    runs.push(run);
    if (run.outcome !== 'passed') break;
  }
  const passed = runs.every(run => run.outcome === 'passed') && runs.length === 2;
  await put(`attempts/${attempt.id}.json`, {
    kind: 'implementation', attempt_id: attempt.id, plan_revision: attempt.plan_revision, unit_id: 'delivery',
    outcome: passed ? 'passed' : 'failed', candidate_revision: 'c2',
    technical_checks: runs.map(run => ({ id: run.check_id, procedure: run.check_id, outcome: run.outcome })),
    ...(!passed && report && { failure: report })
  });
  return { attempt, review, runs, finished: await migration.finish(attempt.id, lead) };
}

test('requires a passing environment check before planning and reports each failure', async () => {
  await withSandbox(async ({ path }) => {
    const { put, migration } = await migrationInDiagnosis(path);
    assert.match((await migration.validate()).blockers.join(), /Missing output artifact: migration-environment.json/);

    await put('migration-environment.json', { ...environment(), tools: [{ id: 'engine', command: [join(path, 'missing', 'godot.exe')] }] });
    assert.match((await migration.validate()).blockers.join(), /Run ge-ms env check/);
    const missing = await migration.checkEnvironment(orchestrator);
    assert.equal(missing.passed, false);
    assert.deepEqual(missing.failures, ['engine']);
    assert.match(missing.results[0].summary[0], /Executable not found/);
    assert.match((await migration.validate()).blockers.join(), /environment check failed for engine/);

    await put('migration-environment.json', { ...environment(), tools: [{ id: 'engine', command: [node], version_args: ['--version'], expected_version: '0.0.0-never' }] });
    assert.match((await migration.checkEnvironment(orchestrator)).results[0].summary[0], /Expected version 0\.0\.0-never/);

    const broken = environment();
    broken.checks[0].command = fail('ERROR: No export template found at the expected path');
    await put('migration-environment.json', broken);
    const preflight = await migration.checkEnvironment(orchestrator);
    assert.deepEqual(preflight.failures, ['project-load']);
    assert.equal(preflight.results.find(result => result.id === 'project-load').failure_class, 'environment');

    await put('migration-environment.json', environment());
    assert.equal((await migration.checkEnvironment(orchestrator)).passed, true);
    assert.equal((await migration.validate()).passed, true);
    assert.deepEqual((await migration.handoff()).artifacts, ['migration-setup.json', 'migration-environment.json', 'migration-diagnosis.json']);
  }, 'ge-ms-env-gate');
});

test('adds the export preset a new destination lacks before the preflight export runs', async () => {
  await withSandbox(async ({ path }) => {
    const { put, migration } = await migrationInDiagnosis(path);
    const presets = join(path, 'destination', 'export_presets.cfg');
    // Stands in for `godot --export-release`: it fails like Godot when the project has no preset file.
    const exporter = [node, '-e', 'if (!require("node:fs").existsSync("export_presets.cfg")) { console.error("ERROR: This project doesn\'t have an `export_presets.cfg` file at its root."); process.exit(1) }'];
    const record = environment();
    record.checks[0] = { id: 'export', kind: 'preflight', command: [...exporter, '--', '--headless', '--export-release', 'Windows Desktop', 'build/game.exe'] };
    await put('migration-environment.json', record);

    const result = await migration.checkEnvironment(orchestrator);
    assert.equal(result.passed, true);
    assert.deepEqual(result.results[0], {
      id: 'project-files', kind: 'project', outcome: 'passed', files: ['export_presets.cfg'],
      summary: ['Added the export preset "Windows Desktop" for Windows Desktop to export_presets.cfg.']
    });
    assert.match(await readFile(presets, 'utf8'), /^name="Windows Desktop"\nplatform="Windows Desktop"$/m);

    // A command that names no preset gets none: the export fails as an environment failure with Godot's message.
    await rm(presets);
    const unnamed = environment();
    unnamed.checks[0] = { id: 'export', kind: 'preflight', command: exporter };
    await put('migration-environment.json', unnamed);
    const failed = await migration.checkEnvironment(orchestrator);
    assert.deepEqual(failed.failures, ['export']);
    const exported = failed.results.find(item => item.id === 'export');
    assert.deepEqual([exported.failure_class, exported.summary[0]],
      ['environment', 'ERROR: This project doesn\'t have an `export_presets.cfg` file at its root.']);
  }, 'ge-ms-env-presets');
});

test('keeps executable paths out of the plan', async () => {
  await withSandbox(async ({ path }) => {
    const { put, migration } = await migrationInDiagnosis(path);
    await put('migration-environment.json', environment());
    await migration.checkEnvironment(orchestrator);
    await migration.advance(orchestrator);
    const withCommand = plan('r1');
    withCommand.units[1].technical_checks[0] = { id: 'build', kind: 'build', procedure: 'Export', command: [node, '-e', ''] };
    await put('migration-plan.json', withCommand);
    await assert.rejects(migration.reviewPlan(), /Put the command in migration-environment.json/);
    const unknown = plan('r1');
    unknown.units[1].technical_checks[0].uses = 'nope';
    await put('migration-plan.json', unknown);
    await assert.rejects(migration.reviewPlan(), /uses nope, which is missing/);
    const mismatched = plan('r1');
    mismatched.units[1].technical_checks[0].uses = 'scenario';
    await put('migration-plan.json', mismatched);
    await assert.rejects(migration.reviewPlan(), /uses the test check scenario/);
    await put('migration-plan.json', plan('r1'));
    const approval = await migration.approve('r1', 'developer', (await migration.reviewPlan()).digest);
    assert.equal(approval.unit_digests, undefined);
  }, 'ge-ms-env-plan');
});

test('routes an environment failure to the environment record without replanning', async () => {
  await withSandbox(async ({ path }) => {
    const context = await readyForImplementation(path);
    const { put, migration } = context;
    const first = await implementFirst(context);

    await put('migration-environment.json', environment({ release: fail('ERROR: No export template found at the expected path') }));
    const failed = await runDelivery(context, { action: 'replan', reason: 'The build does not work.' });
    assert.equal(failed.runs[0].failure_class, 'environment');
    assert.match(failed.runs[0].summary[0], /No export template found/);
    assert.equal(failed.finished.failure.action, 'environment');
    assert.equal(failed.finished.failure.reported.action, 'replan');
    assert.equal(failed.finished.environment_block.check_id, 'build');

    const status = await migration.status(true);
    assert.equal(status.replan_request, undefined);
    assert.equal(status.environment_block.check_id, 'build');
    await assert.rejects(migration.replan('Try another strategy', orchestrator), /Environment failure in build.*Replanning does not change the environment/);
    await assert.rejects(migration.start('delivery', lead), /run ge-ms env check/);

    await put('migration-environment.json', environment());
    assert.equal((await migration.checkEnvironment(orchestrator)).cleared_block, 'build');
    const passed = await runDelivery(context);
    assert.equal(passed.review.checks[0].command.join(' '), environment().checks[1].command.join(' '));
    assert.equal(passed.finished.status, 'passed');
    assert.equal((await migration.advance(orchestrator)).next, 'verification');

    const history = await migration.history();
    assert.equal(history.filter(event => event.type === 'replanned').length, 0);
    assert.deepEqual(history.filter(event => event.type === 'attempt-started').map(event => event.attempt.unit_id), ['first', 'delivery', 'delivery']);
    assert.equal((await migration.status()).attempts.find(attempt => attempt.unit_id === 'first').id, first.id);
  }, 'ge-ms-env-route');
});

test('treats an environment failure that repeats after a passing environment check as a failure of the unit', async () => {
  await withSandbox(async ({ path }) => {
    const context = await readyForImplementation(path, { scenario: fail('ERROR: No export template found at the expected path') });
    const { migration } = context;
    await implementFirst(context);
    const report = { action: 'replan', reason: 'The scenario asks for a template it does not need.' };
    assert.equal((await runDelivery(context, report)).finished.environment_block.check_id, 'smoke');
    // The recorded preflights pass, so another environment check would only repeat the loop.
    assert.equal((await migration.checkEnvironment(orchestrator)).cleared_block, 'smoke');
    const { finished } = await runDelivery(context, report);
    assert.equal(finished.environment_block, undefined);
    assert.match(finished.repair_block.reason, /same failure repeated in delivery/);
    assert.equal((await migration.status()).replan_request.reason, report.reason);
  }, 'ge-ms-env-repeat');
});

test('keeps units after replanning only while the source they port is unchanged', async () => {
  const changes = [
    [{}, ['first', 'delivery']],
    [{ 'art/hero.png': 'redrawn hero bytes' }, []],
    [{ 'Game.yyp': '{ "resources": [] }\n' }, []]
  ];
  await Promise.all(changes.map(([files, carried]) => withSandbox(async ({ path }) => {
    const context = await readyForImplementation(path);
    const { source, put, migration } = context;
    await implementFirst(context);
    await runDelivery(context);
    await writeFiles(source, files);
    await migration.scanSource('ge-ms-source-analyst');
    assert.deepEqual(await migration.replan('The source was scanned again.', orchestrator), { phase: 'diagnosis' });
    await migration.advance(orchestrator);
    await put('migration-plan.json', plan('r2'));
    assert.deepEqual((await migration.approve('r2', 'developer', (await migration.reviewPlan()).digest)).carried_units, carried, JSON.stringify(files));
  }, 'ge-ms-env-source')));
});

test('keeps the order units were implemented in after replanning, whatever their order in the plan', async () => {
  await withSandbox(async ({ path }) => {
    const context = await readyForImplementation(path);
    const { put, migration } = context;
    // The plan lists the final unit first and alpha before beta; beta is implemented before alpha, over the same project file.
    const shared = (revision, procedure) => {
      const data = plan(revision, procedure);
      const [first, delivery] = data.units;
      const extra = ['alpha', 'beta'].map(id => ({
        id, depends_on: ['first'], paths: [`scripts/${id}.gd`, 'project.godot'], technical_checks: [{ id: 'review', kind: 'inspection', procedure: 'Review' }]
      }));
      return { ...data, units: [{ ...delivery, depends_on: ['alpha', 'beta'] }, first, ...extra] };
    };
    const approve = async data => {
      await put('migration-plan.json', data);
      const approval = await migration.approve(data.revision, 'developer', (await migration.reviewPlan()).digest);
      await migration.advance(orchestrator);
      return approval;
    };
    await migration.replan('Split the rooms.', orchestrator);
    await approve(shared('r2'));
    await implementFirst(context);
    for (const [index, id] of ['beta', 'alpha'].entries()) {
      await implementUnit(context, id, 'review', { [`scripts/${id}.gd`]: 'extends Node\n', 'project.godot': `config_version=5\n; ${index}\n` });
    }
    const { attempt } = await runDelivery(context);

    await migration.replan('Clarify the criterion.', orchestrator);
    const next = shared('r3');
    next.criteria[0].expected = 'The original sprite is used, byte for byte';
    assert.deepEqual((await approve(next)).carried_units, ['first', 'beta', 'alpha', 'delivery']);
    const contract = await migration.validate();
    assert.deepEqual(contract.blockers, []);
    assert.equal(contract.details.candidate.attempt_id, attempt.id);
  }, 'ge-ms-env-order');
});

test('stops a repeated failure early, keeps unchanged units after replanning and bounds replans', async () => {
  await withSandbox(async ({ path }) => {
    const context = await readyForImplementation(path, { scenario: fail('AssertionError: expected 3 cells but got 2') });
    const { put, migration } = context;
    const first = await implementFirst(context);

    const once = await runDelivery(context, { action: 'autofix', reason: 'Snake grows one cell too few.' });
    assert.equal(once.runs[1].failure_class, 'test');
    assert.equal(once.finished.repair_block, undefined);
    const twice = await runDelivery(context, { action: 'autofix', reason: 'Snake still grows one cell too few.' });
    assert.match(twice.finished.repair_block.reason, /same failure repeated in delivery/);

    await migration.allowRetry('The developer asks to change the growth approach.', orchestrator);
    assert.deepEqual(await migration.replan('Growth needs a different approach.', orchestrator), { phase: 'planning' });
    await put('migration-environment.json', environment());
    await put('migration-plan.json', plan('r2', 'Play the first room, eat one item and count three cells'));
    const approval = await migration.approve('r2', 'developer', (await migration.reviewPlan()).digest);
    assert.deepEqual(approval.carried_units, ['first']);
    await migration.advance(orchestrator);
    const kept = (await migration.status()).attempts;
    assert.deepEqual(kept.map(attempt => [attempt.id, attempt.carried_from?.revision]), [[first.id, 'r1']]);
    assert.equal((await runDelivery(context)).finished.status, 'passed');
    assert.equal((await migration.validate()).passed, true);

    const { state } = await migration.state.current();
    assert.equal(state.replan_count, 1);
  }, 'ge-ms-env-loop');
});

test('requires the developer to override the replanning budget', async () => {
  await withSandbox(async ({ path }) => {
    const { migration } = await readyForImplementation(path);
    await migration.replan('First change of scope.', orchestrator);
    await migration.replan('Second change of scope.', orchestrator);
    await assert.rejects(migration.replan('Third change of scope.', orchestrator), /replanning budget \(2\) is used up/);
    assert.deepEqual(await migration.replan('Developer approved a third revision.', orchestrator, true), { phase: 'planning' });
    const replans = (await migration.history()).filter(event => event.type === 'replanned');
    assert.equal(replans.at(-1).budget_override, true);
    assert.equal((await migration.status(true)).replan_count, 3);
  }, 'ge-ms-env-budget');
});
