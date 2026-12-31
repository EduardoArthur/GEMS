import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { installGems } from '../../src/cli/commands/ge-ms-install.js';
import { Migration } from '../../src/ge-ms/migration/migration.js';
import { renderPlanReview } from '../../src/ge-ms/migration/plan-review.js';
import { withSandbox, writeFiles } from '../helpers/sandbox.js';
import { javaDescription, javaSource, unknownDescription, unknownSource } from '../helpers/unknown-source.js';

const node = process.execPath;
const sha = value => createHash('sha256').update(value).digest('hex');
const analyst = 'ge-ms-source-analyst';
const orchestrator = 'ge-ms-orchestrator';
const lead = 'ge-ms-godot-gdscript-lead';

async function setup(root, { files = unknownSource, engine = 'lua-engine-1', version = '1.9', project = 'config_version=5\n' } = {}) {
  const destination = join(root, 'destination');
  const source = join(root, 'source');
  await writeFiles(source, files);
  await mkdir(destination, { recursive: true });
  await writeFile(join(destination, 'project.godot'), project);
  await installGems({ yes: true, ide: 'none' }, destination);
  const put = async (name, value) => {
    const file = join(destination, '_ge-ms-output', name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  await put('migration-setup.json', {
    kind: 'setup', source_path: '../source', source_engine: engine, source_version: version,
    target_engine: 'godot-4', target_version: '4.3', platform: 'Windows desktop'
  });
  await put('migration-environment.json', {
    kind: 'environment', tools: [{ id: 'engine', command: [node], version_args: ['--version'] }],
    checks: [{ id: 'release', kind: 'build', command: [node, '-e', ''] }, { id: 'scenario', kind: 'test', command: [node, '-e', ''] }]
  });
  const migration = await Migration.load(destination);
  await migration.checkEnvironment(orchestrator);
  return { destination, put, write: (name, text) => writeFiles(destination, { [name]: text }), migration };
}

// Every scanned original is out of scope here, so the plan below needs no content mappings.
const excludeAll = inventory => inventory.authored_content.map(item => ({ id: item.id, reason: 'Out of scope for this test' }));

const plan = extra => ({
  kind: 'plan', revision: 'r1', strategy: 'Port the player script.', playable_validation_unit: 'first', final_validation_unit: 'delivery',
  content_mappings: [],
  units: [
    { id: 'first', depends_on: [], paths: ['scripts/player.gd'], technical_checks: [{ id: 'playable', kind: 'playable-observation', procedure: 'Developer plays the level' }] },
    { id: 'delivery', depends_on: ['first'], paths: [], technical_checks: [{ id: 'build', kind: 'build', procedure: 'Export', uses: 'release' }, { id: 'test', kind: 'test', procedure: 'Scenario', uses: 'scenario' }] }
  ],
  criteria: [{ id: 'moves', phase: 'verification', scenario: 'Start the level', method: 'Observe the player', expected: 'The player moves', required: true, tolerance: null }],
  ...extra
});

test('requires a description for an unknown source engine, scans with it and maps the route with the plan', async () => {
  await withSandbox(async ({ path }) => {
    const { put, migration } = await setup(path);

    // Without a description, GE-MS asks for one instead of scanning media only.
    const first = await migration.next();
    assert.deepEqual([first.agent, first.capability], ['ge-ms-source-analyst', 'describe-source']);
    await assert.rejects(migration.scanSource(analyst), /no adapter for the source engine lua-engine-1/);
    await put('source-description.json', { ...unknownDescription, engine: 'other-engine' });
    await assert.rejects(migration.scanSource(analyst), /describes other-engine, but the setup names lua-engine-1/);

    await put('source-description.json', unknownDescription);
    const scan = await migration.scanSource(analyst);
    assert.deepEqual(scan.kinds, { animation: 1, asset: 3, map: 1 });
    const inventory = JSON.parse(await readFile(join(path, 'destination', '_ge-ms-output', 'source-inventory.json'), 'utf8'));
    const diagnosis = {
      kind: 'diagnosis', source_revision: 'scan', inventory: ['player'], reference_scenarios: ['Start the level'],
      coverage: [{ item: 'Player script', status: 'supported', notes: 'Lua to GDScript' }], blockers: [], excluded_content: excludeAll(inventory)
    };
    await put('migration-diagnosis.json', diagnosis);
    assert.equal((await migration.validate()).passed, true);

    // A description changed after the scan, or one whose languages match nothing, blocks the handoff.
    await put('source-description.json', { ...unknownDescription, notes: 'Edited after the scan.' });
    assert.match((await migration.validate()).blockers.join(), /source-description\.json changed after the source scan/);
    await put('source-description.json', { ...unknownDescription, languages: [{ extensions: ['.nothing'], language: 'lua' }] });
    await migration.scanSource(analyst);
    const rescanned = JSON.parse(await readFile(join(path, 'destination', '_ge-ms-output', 'source-inventory.json'), 'utf8'));
    await put('migration-diagnosis.json', { ...diagnosis, excluded_content: excludeAll(rescanned) });
    assert.match((await migration.validate()).blockers.join(), /No source file has the extensions declared in source-description\.json: \.nothing/);
    await put('source-description.json', unknownDescription);
    await migration.scanSource(analyst);
    await put('migration-diagnosis.json', diagnosis);
    assert.equal((await migration.advance('ge-ms-orchestrator', 'diagnosis')).passed, true);

    // No recipe exists for this route: the plan must carry a route mapping, which its review shows.
    await put('migration-plan.json', plan());
    assert.equal((await migration.next()).capability, 'assess-route');
    await assert.rejects(migration.reviewPlan(), /No recipe exists for the route from lua-engine-1/);
    const mapping = '# Route mapping: lua-engine-1 to Godot 4\n\n| Source | Destination |\n| --- | --- |\n| init | _ready |\n';
    await put('route-mapping.md', mapping);
    await put('migration-plan.json', plan({ route_mapping: { file: 'route-mapping.md', sha256: sha(mapping) } }));
    const review = await migration.reviewPlan();
    assert.match(renderPlanReview(review), /\*\*Route mapping\*\* · route-mapping\.md \(SHA-256/);
    await put('route-mapping.md', `${mapping}| update | _physics_process |\n`);
    await assert.rejects(migration.reviewPlan(), /route-mapping\.md changed after the plan referenced it/);
  }, 'ge-ms-unknown-source');
});

const scene = references => ['[gd_scene format=3]', ...references.map((path, index) =>
  `[ext_resource type="Resource" path="res://${path}" id="${index + 1}"]`), ''].join('\n');

test('migrates a Java game without an engine to Godot, from its description to the delivery', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, put, write, migration } = await setup(path, {
      files: javaSource, engine: 'java-awt', version: '17',
      project: 'config_version=5\n\n[application]\nrun/main_scene="res://scenes/level1.tscn"\n'
    });

    // Diagnosis: the Analyst describes the Java project, and the scan follows its classpath references.
    const describe = await migration.next();
    assert.equal(describe.capability, 'describe-source');
    assert.match(describe.action, /Languages GE-MS reads: .*\bjava\b/);
    await put('source-description.json', javaDescription);
    assert.deepEqual((await migration.scanSource(analyst)).kinds, { asset: 4, map: 1 });
    const inventory = JSON.parse(await readFile(join(destination, '_ge-ms-output', 'source-inventory.json'), 'utf8'));
    const idOf = file => inventory.authored_content.find(item => item.path === `src/main/resources/${file}`).id;
    await put('migration-diagnosis.json', {
      kind: 'diagnosis', source_revision: 'scan', inventory: ['Player', 'Coins', 'Level 1'], reference_scenarios: ['Start the game and hold left'],
      coverage: [{ item: 'Swing loop and drawing', status: 'supported', notes: 'Rebuilt as a Godot scene' }], blockers: []
    });
    assert.equal((await migration.advance(orchestrator, 'diagnosis')).passed, true);

    // Planning: no recipe exists from java-awt, so the plan carries the route mapping the developer approves.
    assert.equal((await migration.next()).capability, 'assess-route');
    const mapping = [
      '# Route mapping: java-awt to Godot 4', '',
      '| Source | Destination |', '| --- | --- |',
      '| `Game.run` loop at 60 updates per second | `_physics_process`, physics ticks at 60 |',
      '| `paintComponent` drawing | `Sprite2D` nodes in `scenes/level1.tscn` |',
      '| `levels/level1.txt` grid | Tiles placed in `scenes/level1.tscn` |', ''
    ].join('\n');
    await put('route-mapping.md', mapping);
    const copy = (file, target) => ({ source_id: idOf(file), unit_id: 'first', mode: 'copy', target, criterion_id: 'originals' });
    const assets = ['assets/hero.png', 'assets/coin_0.png', 'assets/coin_1.png', 'assets/hit.wav'];
    await put('migration-plan.json', {
      kind: 'plan', revision: 'r1', strategy: 'Rebuild the Swing loop as a Godot scene with a player script.',
      playable_validation_unit: 'first', final_validation_unit: 'delivery',
      route_mapping: { file: 'route-mapping.md', sha256: sha(mapping) },
      content_mappings: [
        copy('sprites/hero.png', assets[0]), copy('sprites/coin_0.png', assets[1]), copy('sprites/coin_1.png', assets[2]), copy('sounds/hit.wav', assets[3]),
        { source_id: idOf('levels/level1.txt'), unit_id: 'first', mode: 'adapt', target: 'scenes/level1.tscn', criterion_id: 'originals' }
      ],
      units: [
        {
          id: 'first', depends_on: [], paths: [...assets, 'scenes/level1.tscn', 'scripts/player.gd'],
          technical_checks: [{ id: 'playable', kind: 'playable-observation', procedure: 'Developer plays level 1' }]
        },
        {
          id: 'delivery', depends_on: ['first'], paths: [],
          technical_checks: [{ id: 'build', kind: 'build', procedure: 'Export', uses: 'release' }, { id: 'test', kind: 'test', procedure: 'Scenario', uses: 'scenario' }]
        }
      ],
      criteria: [
        { id: 'originals', phase: 'verification', scenario: 'Start the game', method: 'Content report', expected: 'Original sprites, sound and level in use', required: true, tolerance: null },
        { id: 'moves', phase: 'verification', scenario: 'Start the game and hold left', method: 'Compare positions', expected: 'The player moves 4 pixels per tick', required: true, tolerance: null }
      ]
    });
    const review = await migration.reviewPlan();
    assert.match(renderPlanReview(review), /\*\*Route mapping\*\* · route-mapping\.md/);
    await migration.approve('r1', 'developer', review.digest);
    const advanced = async () => {
      const report = await migration.advance(orchestrator);
      assert.deepEqual(report.blockers, []);
      return report.next;
    };
    assert.equal(await advanced(), 'implementation');

    // Implementation: originals copied, the level adapted into a scene, Java methods annotated in GDScript.
    const first = await migration.start('first', lead);
    assert.deepEqual((await migration.transferAssets(lead)).counts, { copied: 4, 'needs-adaptation': 1 });
    await write('scenes/level1.tscn', scene([...assets, 'scripts/player.gd']));
    await write('scripts/player.gd', [
      'extends Sprite2D', '',
      '## src: src/main/java/com/example/dodge/Player.java:update',
      '## src: src/main/java/com/example/dodge/Game.java:update',
      'func _physics_process(_delta: float) -> void:',
      '\tif Input.is_action_pressed("ui_left"):',
      '\t\tposition.x -= 4', '',
      '## src: src/main/java/com/example/dodge/Player.java:draw', ''
    ].join('\n'));
    await put(`observations/${first.id}.txt`, 'Developer played level 1.');
    await put(`attempts/${first.id}.json`, {
      kind: 'implementation', attempt_id: first.id, plan_revision: 'r1', unit_id: 'first', outcome: 'passed', candidate_revision: 'c1',
      technical_checks: [{ id: 'playable', procedure: 'Play', outcome: 'passed', evidence: [`observations/${first.id}.txt`] }]
    });
    assert.equal((await migration.finish(first.id, lead)).status, 'passed');
    const delivery = await migration.start('delivery', lead);
    await migration.approveValidation(delivery.id, 'developer', (await migration.reviewValidation(delivery.id)).digest);
    for (const check of ['build', 'test']) assert.equal((await migration.runCheck(delivery.id, check, lead)).outcome, 'passed');
    await put(`attempts/${delivery.id}.json`, {
      kind: 'implementation', attempt_id: delivery.id, plan_revision: 'r1', unit_id: 'delivery', outcome: 'passed', candidate_revision: 'c2',
      technical_checks: [{ id: 'build', procedure: 'b', outcome: 'passed' }, { id: 'test', procedure: 't', outcome: 'passed' }]
    });
    assert.equal((await migration.finish(delivery.id, lead)).status, 'passed');
    assert.equal(await advanced(), 'verification');

    // Every original is bound in the destination; three of the eight Java methods have a counterpart.
    const { state } = await migration.state.current();
    assert.deepEqual([state.content_report.in_scope, state.content_report.bound, state.content_report.arr, state.content_report.new_media], [5, 5, 1, 0]);
    assert.deepEqual([state.coverage_report.source_symbols, state.coverage_report.covered], [8, 3]);

    // Verification and delivery.
    await put('runs/hold-left.log', 'Both games moved the player 4 pixels per tick.');
    await put('migration-verification.json', {
      kind: 'verification', plan_revision: 'r1', attempt_id: delivery.id, candidate_revision: 'c2',
      results: [
        { criterion_id: 'originals', outcome: 'passed', evidence: ['runs/hold-left.log'], notes: 'All five originals are bound.' },
        { criterion_id: 'moves', outcome: 'passed', evidence: ['runs/hold-left.log'], notes: 'Same displacement per tick.' }
      ]
    });
    await migration.submitVerification('ge-ms-equivalence-verifier');
    assert.equal(await advanced(), 'complete');
    assert.equal((await migration.status()).phase, 'complete');
  }, 'ge-ms-java-source');
});
