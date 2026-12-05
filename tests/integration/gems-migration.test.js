import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import yaml from 'js-yaml';
import { installGems } from '../../src/cli/commands/gems-install.js';
import { Migration } from '../../src/gems/migration.js';
import { renderPlanReview } from '../../src/gems/plan-review.js';
import { executeTechnicalCheck } from '../../src/gems/technical-checks.js';
import { bundleEvidence } from '../../src/gems/evidence-runs.js';
import { codexUsage } from '../../src/gems/assistants/codex-usage.js';
import { importUsage, summarizeUsage } from '../../src/gems/token-usage.js';
import { checkpointUsage, migrationUsageReport, trackUsage } from '../../src/gems/automatic-usage.js';
import { withSandbox } from '../helpers/sandbox.js';

async function fixture(root, { separated = false, environment = false } = {}) {
  const destination = join(root, 'destination');
  const source = join(root, 'source');
  await mkdir(source);
  await mkdir(destination);
  await writeFile(join(source, 'project.godot'), 'source fixture\n');
  await writeFile(join(destination, 'Game.uproject'), '{}\n');
  await installGems({ yes: true, ide: 'none' }, destination);
  // These tests cover migrations approved before the environment record; the environment tests opt in.
  const configPath = join(destination, '_gems', '_config', 'project-config.yaml');
  const config = yaml.load(await readFile(configPath, 'utf8'));
  if (!separated) delete config.execution_policy;
  if (!environment) {
    delete config.environment_policy;
    delete config.validation_policy;
    delete config.content_policy;
  }
  await writeFile(configPath, yaml.dump(config));
  const put = async (name, value) => {
    const path = join(destination, '_gems-output', name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const setup = {
    kind: 'setup', source_path: '../source', source_engine: 'godot-4', source_version: '4.5.1',
    target_engine: 'unreal-5', target_version: '5.8.4', platform: 'Windows desktop'
  };
  const diagnosis = {
    kind: 'diagnosis', source_revision: 'source-r1', inventory: ['Player scene'],
    reference_scenarios: ['Jump from the floor with a single input'],
    coverage: [{ item: 'Jump input', status: 'supported', notes: 'Can be reimplemented' }], blockers: []
  };
  const plan = {
    kind: 'plan', revision: 'r1', strategy: 'Port the input and jump logic.',
    units: [
      { id: 'input', depends_on: [], paths: ['Input.cpp'], technical_checks: [{ id: 'compile', procedure: 'Compile input' }] },
      { id: 'jump', depends_on: ['input'], paths: ['Jump.cpp'], technical_checks: [{ id: 'compile', procedure: 'Compile jump' }] }
    ],
    criteria: [
      { id: 'jumps', phase: 'verification', scenario: 'Press jump', method: 'Compare recorded movement', expected: 'Player leaves floor', required: true, tolerance: null },
      { id: 'animation', phase: 'verification', scenario: 'Press jump', method: 'Inspect capture', expected: 'Animation starts', required: false, tolerance: null }
    ]
  };
  return { destination, source, put, setup, diagnosis, plan };
}

test('attributes Codex usage to its attempt and counts a repeated import once', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, put, setup, diagnosis, plan } = await fixture(path);
    const migration = await Migration.load(destination);
    await put('migration-setup.json', { ...setup, validation_profile: 'audit' });
    await put('migration-diagnosis.json', diagnosis);
    await migration.advance('orchestrator');
    await put('migration-plan.json', plan);
    await assert.rejects(migration.approve('r1', 'developer'), /audit validation profile/);
    await put('migration-plan.json', { ...plan, validation_profile: 'audit' });
    await migration.approve('r1', 'developer');
    await migration.advance('orchestrator');
    const attempt = await migration.start('input', 'engine-specialist');
    const { sequence } = await migration.status(true);
    const stream = join(path, 'run.jsonl');
    await writeFile(stream, [
      { type: 'thread.started', thread_id: 'example-thread' },
      { type: 'turn.started' },
      { type: 'item.completed', item: { text: 'private conversation text' } },
      { type: 'turn.completed', usage: { input_tokens: 80, output_tokens: 20, cached_input_tokens: 30, reasoning_output_tokens: 7 } },
      { type: 'turn.started' },
      { type: 'turn.failed' }
    ].map(JSON.stringify).join('\n'));
    const options = { source: 'codex-exec', phase: 'implementation', attempt: attempt.id };
    const record = await importUsage(migration, stream, options);
    assert.equal(record.plan_revision, 'r1');
    assert.equal(record.tokens.total_tokens, 100);
    assert.equal(record.tokens.cached_input_tokens, 30);
    assert.equal(record.coverage, 'partial');
    assert.equal(record.status, 'failed');
    assert.doesNotMatch(JSON.stringify(record), /private conversation text/);
    assert.deepEqual(await importUsage(migration, stream, options), JSON.parse(JSON.stringify(record)));
    const usage = await summarizeUsage(migration.artifacts);
    assert.equal(usage.by_unit.input.runs, 1);
    assert.equal(usage.by_phase.implementation.observed_tokens.total_tokens, 100);
    assert.equal((await migration.status(true)).sequence, sequence);
  }, 'gems-usage');
});

test('reviews the plan without approving it and rejects edits made under the same revision', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, put, setup, diagnosis, plan } = await fixture(path);
    const migration = await Migration.load(destination);
    await put('migration-setup.json', setup);
    await put('migration-diagnosis.json', diagnosis);
    await migration.advance('orchestrator');
    await put('migration-plan.json', plan);

    const before = await migration.history();
    const review = await migration.reviewPlan();
    assert.equal(review.plan.revision, 'r1');
    assert.match(review.digest, /^[a-f0-9]{64}$/);
    assert.deepEqual(await migration.history(), before);

    await put('migration-plan.json', { ...plan, strategy: 'A different strategy with the same revision.' });
    await assert.rejects(migration.approve('r1', 'developer', review.digest), /plan changed after it was displayed/);
    assert.deepEqual(await migration.history(), before);
    const latest = await migration.reviewPlan();
    const approval = await migration.approve('r1', 'developer', latest.digest);
    assert.equal(approval.digest, latest.digest);
    assert.equal((await migration.status()).phase, 'planning');
  }, 'gems-plan-review');
});

test('reads only the selected session interval and excludes overlapping imports', async () => {
  await withSandbox(async ({ path }) => {
    const { destination } = await fixture(path);
    const migration = await Migration.load(destination);
    const stream = join(path, 'session.jsonl');
    await writeFile(stream, [
      { type: 'session_meta', payload: { id: 'session-a', cwd: destination } },
      ...[10, 30, 45].map((input_tokens, i) => ({
        type: 'event_msg', timestamp: `2026-11-28T00:0${i}:00Z`,
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens, output_tokens: i * 5 } } }
      }))
    ].map(JSON.stringify).join('\n'));
    const options = { source: 'codex-session', phase: 'verification', from: '2026-11-28T00:01:00Z', to: '2026-11-28T00:02:00Z' };
    const record = await importUsage(migration, stream, options);
    assert.equal(record.tokens.total_tokens, 25);
    assert.equal(record.tokens.cached_input_tokens, null);
    assert.equal(record.coverage, 'partial');
    await assert.rejects(codexUsage.collect(stream, { ...options, projectRoot: path }), /not recorded in this destination/);
    await importUsage(migration, stream, { ...options, to: '2026-11-28T00:03:00Z' });
    const usage = await summarizeUsage(migration.artifacts, 'verification');
    assert.equal(usage.by_phase.verification.counted_runs, 0);
    assert.equal(usage.overlapping_imports.length, 2);
  }, 'gems-session-usage');
});

test('automatically counts only tracked Codex logs and their subagents, by phase and at a durable checkpoint', async () => {
  await withSandbox(async ({ path }) => {
    const { destination } = await fixture(path);
    const realMigration = await Migration.load(destination);
    const thread = '019ad000-abcd-7000-8000-0123456789ab';
    const unrelated = '019ad000-abcd-7000-8000-0123456789ac';
    const codexHome = join(path, 'codex-home');
    const sessions = join(codexHome, 'sessions', '2026', '11', '29');
    await mkdir(sessions, { recursive: true });
    const log = (id, values) => [
      { type: 'session_meta', payload: { id, cwd: destination } },
      ...values.map(([second, input_tokens, output_tokens]) => ({
        type: 'event_msg', timestamp: `2026-11-29T15:00:${second}Z`,
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens, output_tokens } } }
      }))
    ].map(JSON.stringify).join('\n');
    await writeFile(join(sessions, `rollout-test-${thread}.jsonl`), log(thread, [['00', 5, 2], ['11', 15, 4], ['22', 35, 9]]));
    await writeFile(join(sessions, `rollout-test-${unrelated}.jsonl`), log(unrelated, [['00', 1, 0], ['22', 9999, 0]]));
    // A subagent of the tracked thread, in its own log, starting from 30 inherited input tokens: 25 + 12 tokens are its own.
    const child = '019ad000-abcd-7000-8000-0123456789ad';
    await writeFile(join(sessions, `rollout-sub-${child}.jsonl`), [
      { type: 'session_meta', payload: { id: child, cwd: destination, parent_thread_id: thread, thread_source: 'guardian_review' } },
      { type: 'event_msg', timestamp: '2026-11-29T15:00:21Z', payload: { type: 'token_count', info: {
        total_token_usage: { input_tokens: 50, output_tokens: 10 }, last_token_usage: { input_tokens: 20, output_tokens: 5 }
      } } },
      { type: 'event_msg', timestamp: '2026-11-29T15:00:25Z', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 60, output_tokens: 12 } } } }
    ].map(JSON.stringify).join('\n'));
    const oldCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = codexHome;
    try {
      const events = [
        { type: 'initialized', phase: 'diagnosis', timestamp: '2026-11-29T15:00:10Z', sequence: 1 },
        { type: 'phase-advanced', phase: 'diagnosis', next: 'planning', timestamp: '2026-11-29T15:00:20Z', sequence: 2 }
      ];
      const migration = {
        artifacts: realMigration.artifacts, history: async () => events,
        state: { current: async () => events.at(-1) }
      };
      // The project is installed for manual loading, so the assistant is named explicitly.
      const track = () => trackUsage(migration.artifacts, { assistant: 'codex', session: thread });
      await Promise.all([track(), track()]);
      await assert.rejects(trackUsage(migration.artifacts, { session: thread }), /Pass --assistant/);
      const checkpoint = await checkpointUsage(migration, 'diagnosis');
      assert.equal(checkpoint.phase_total.observed_tokens.total_tokens, 12);
      assert.equal(checkpoint.migration_total.observed_tokens.total_tokens, 12);
      assert.equal(JSON.parse(await readFile(join(destination, '_gems-output', checkpoint.path), 'utf8')).event_sequence, 2);

      const report = await migrationUsageReport(migration, 'planning', Date.parse('2026-11-29T15:00:30Z'));
      assert.equal(report.total.observed_tokens.total_tokens, 74);
      assert.equal(report.by_phase.planning.observed_tokens.total_tokens, 62);
      assert.equal(report.tracking.tracked_threads, 1);
      assert.equal(report.tracking.subagent_sessions, 1);
      assert.equal(report.by_phase.diagnosis, undefined);

      await importUsage(realMigration, join(sessions, `rollout-test-${thread}.jsonl`), {
        source: 'codex-session', phase: 'planning', from: '2026-11-29T15:00:20Z', to: '2026-11-29T15:00:30Z'
      });
      const combined = await migrationUsageReport(migration, undefined, Date.parse('2026-11-29T15:00:30Z'));
      // The manual import replaces the tracked thread's automatic count, not its subagent's.
      assert.equal(combined.total.observed_tokens.total_tokens, 62);
      assert.match(combined.tracking.warnings.join(), /avoid double counting/);
    } finally {
      if (oldCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = oldCodexHome;
    }
  }, 'gems-auto-usage');
});

test('checks asset copies and binds bundled files to the candidate and plan', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, source, put, setup } = await fixture(path);
    const migration = await Migration.load(destination);
    await put('migration-setup.json', setup);
    await writeFile(join(source, 'sound.wav'), 'source bytes');
    await writeFile(join(destination, 'sound.wav'), 'source bytes');
    await writeFile(join(destination, 'sound.uasset'), 'imported bytes');
    const mapping = [
      { source: 'sound.wav', target: 'sound.wav', mode: 'copy' },
      { source: 'sound.wav', target: 'sound.uasset', mode: 'import' },
      { source: 'sound.wav', target: 'missing.uasset', mode: 'import' }
    ];
    const inventory = await migration.artifacts.assetInventory(mapping);
    assert.equal(inventory.passed, false);
    assert.deepEqual(inventory.assets.map(asset => asset.result), ['identical', 'present', 'missing']);
    assert.equal((await migration.artifacts.assetInventory(mapping.slice(0, 1))).passed, true);
    await writeFile(join(destination, 'sound.wav'), 'changed bytes');
    assert.equal((await migration.artifacts.assetInventory(mapping.slice(0, 1))).assets[0].result, 'different');
    await put('summary.json', { passed: true });
    const run = await bundleEvidence(migration.artifacts, 'packaged-smoke', {
      scenario: 'Launch and play', revision: 'r1', candidate: 'candidate-a', file: ['summary.json']
    });
    await migration.artifacts.evidence([run.path], undefined, { revision: 'r1', candidate: 'candidate-a' });
    await assert.rejects(migration.artifacts.evidence([run.path], undefined, { revision: 'r1', candidate: 'candidate-b' }), /does not match/);
    await put('summary.json', { passed: false });
    await assert.rejects(migration.artifacts.evidence([run.path]), /Evidence run file changed/);
  }, 'gems-evidence-run');
});

test('separates execution, verification and replanning for a managed migration', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, put, setup, diagnosis, plan } = await fixture(path, { separated: true });
    const { artifacts } = await Migration.load(destination);
    let denyTestLaunch = false;
    const migration = new Migration(artifacts, (artifacts, run, command) => {
      if (denyTestLaunch && run.check_id === 'smoke') {
        return executeTechnicalCheck(artifacts, run, command, () => {
          throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
        });
      }
      return executeTechnicalCheck(artifacts, run, command);
    });
    const orchestrator = 'gems-orchestrator';
    const implementer = 'gems-ue5-programmer-lead';
    const verifier = 'gems-equivalence-verifier';
    await put('migration-setup.json', setup);
    await put('migration-diagnosis.json', { ...diagnosis, authored_content: [] });
    await migration.advance(orchestrator);

    const inspect = { id: 'review', kind: 'inspection', procedure: 'Review the code mapping' };
    const build = { id: 'build', kind: 'build', procedure: 'Build the package', command: [process.execPath, '-e', 'console.log("fixture build");'] };
    const smoke = { id: 'smoke', kind: 'test', procedure: 'Run the packaged scenario', command: [
      process.execPath, '-e', 'process.exit(require("node:fs").readFileSync("Input.cpp", "utf8") === "bug" ? 12 : 0)'
    ] };
    const playable = { id: 'playable', kind: 'playable-observation', procedure: 'Play the first scene in the editor' };
    const [input, jump] = [
      { ...plan.units[0], technical_checks: [inspect] },
      { ...plan.units[1], technical_checks: [playable] }
    ];
    const delivery = { id: 'delivery', depends_on: ['jump'], paths: [], technical_checks: [build, smoke] };
    const scheduled = { ...plan, final_validation_unit: 'delivery' };
    await put('migration-plan.json', { ...scheduled, units: [input, jump, delivery] });
    await assert.rejects(migration.reviewPlan(), /Declare an early playable validation unit/);
    Object.assign(scheduled, { playable_validation_unit: jump.id, content_mappings: [] });
    await put('migration-plan.json', { ...scheduled, units: [input, jump, { ...delivery, depends_on: ['input'] }] });
    await assert.rejects(migration.reviewPlan(), /depend on every other unit/);
    await put('migration-plan.json', { ...scheduled, units: [{ ...input, technical_checks: [build] }, jump, delivery] });
    await assert.rejects(migration.reviewPlan(), /Schedule build check build only in final validation/);
    await put('migration-plan.json', { ...scheduled, units: [input, { ...jump, technical_checks: [playable, smoke] }, delivery] });
    await assert.rejects(migration.reviewPlan(), /Schedule test check smoke only in final validation/);
    await put('migration-plan.json', { ...scheduled, units: [input, jump, {
      ...delivery, technical_checks: [build, smoke, { ...smoke, id: 'duplicate-test' }]
    }] });
    await assert.rejects(migration.reviewPlan(), /must include exactly one test check/);
    const unrelated = { ...input, id: 'expansion', paths: ['AnotherLevel.cpp'] };
    await put('migration-plan.json', { ...scheduled, units: [input, jump, unrelated, { ...delivery, depends_on: ['jump', unrelated.id] }] });
    await assert.rejects(migration.reviewPlan(), /must depend on playable validation unit/);
    await put('migration-plan.json', { ...scheduled, units: [input, jump, delivery] });
    await migration.approve('r1', 'developer', (await migration.reviewPlan()).digest);
    await assert.rejects(migration.advance(implementer), /belongs to gems-orchestrator/);
    await migration.advance(orchestrator);
    await assert.rejects(migration.start(input.id, orchestrator), /Only the destination Engine Specialist/);
    await assert.rejects(migration.start(input.id, 'gems-ue5-architect'), /Only the destination Engine Specialist/);
    await assert.rejects(migration.start(delivery.id, implementer), /waiting for: jump/);

    const reportPath = attempt => `attempts/${attempt.id}.json`;
    const reportFor = (attempt, technicalChecks) => ({
      kind: 'implementation', attempt_id: attempt.id, plan_revision: 'r1', unit_id: attempt.unit_id,
      candidate_revision: `candidate-${attempt.id}`, outcome: 'passed', technical_checks: technicalChecks
    });
    async function finishInspection(unit, content = unit.id) {
      const attempt = await migration.start(unit.id, implementer);
      await assert.rejects(migration.runCheck(attempt.id, 'build', implementer), /only in the open final validation attempt/);
      await writeFile(join(destination, unit.paths[0]), content);
      await put(reportPath(attempt), reportFor(attempt, [{ ...inspect, outcome: 'passed' }]));
      await assert.rejects(migration.finish(attempt.id, orchestrator), /belongs to gems-ue5-programmer-lead/);
      await migration.finish(attempt.id, implementer);
    }
    async function finishPlayable() {
      const attempt = await migration.start(jump.id, implementer);
      await writeFile(join(destination, jump.paths[0]), 'jump');
      await assert.rejects(migration.reviewValidation(attempt.id), /only in the open final validation attempt/);
      const observed = { ...playable, outcome: 'passed' };
      await put(reportPath(attempt), reportFor(attempt, [observed]));
      await assert.rejects(migration.finish(attempt.id, implementer), /Validation checks need evidence: playable/);
      const evidence = `observations/${attempt.id}.txt`;
      await put(evidence, 'Editor playthrough: the stage loaded and the jump input moved the player.');
      await put(reportPath(attempt), reportFor(attempt, [{ ...observed, evidence: [evidence] }]));
      await migration.finish(attempt.id, implementer);
    }
    await finishInspection(input, 'bug');
    await finishPlayable();
    assert.match((await migration.handoff()).blockers.join(), /passed current attempt: delivery/);

    const attempt = await migration.start(delivery.id, implementer);
    const checks = [build, smoke].map(check => ({ ...check, outcome: 'passed' }));
    await put(reportPath(attempt), reportFor(attempt, checks));
    await assert.rejects(migration.finish(attempt.id, implementer), /Run these validation checks through GEMS/);
    await assert.rejects(migration.runCheck(attempt.id, build.id, orchestrator), /belongs to gems-ue5-programmer-lead/);
    await assert.rejects(migration.runCheck(attempt.id, smoke.id, implementer), /Finish the approved build/);
    await assert.rejects(migration.runCheck(attempt.id, build.id, implementer), /require explicit approval/);
    const reviewed = await migration.reviewValidation(attempt.id);
    assert.deepEqual(reviewed.checks, [build, smoke]);
    await writeFile(join(destination, input.paths[0]), 'changed-before-approval');
    await assert.rejects(migration.approveValidation(attempt.id, 'developer', reviewed.digest), /changed after review/);
    await writeFile(join(destination, input.paths[0]), 'bug');
    await migration.approveValidation(attempt.id, 'developer', reviewed.digest);
    await writeFile(join(destination, input.paths[0]), 'changed-after-approval');
    await assert.rejects(migration.runCheck(attempt.id, build.id, implementer), /require explicit approval/);
    await writeFile(join(destination, input.paths[0]), 'bug');
    const run = await migration.runCheck(attempt.id, build.id, implementer);
    assert.match(await readFile(join(destination, '_gems-output', run.evidence.path), 'utf8'), /fixture build/);
    await assert.rejects(migration.runCheck(attempt.id, build.id, implementer), /already recorded/);
    assert.equal((await migration.runCheck(attempt.id, smoke.id, implementer)).exit_code, 12);
    await put(reportPath(attempt), {
      ...reportFor(attempt, [{ ...build, outcome: 'passed' }, { ...smoke, outcome: 'failed' }]),
      outcome: 'failed', failure: { action: 'autofix', reason: 'Correct the input condition.' }
    });
    await migration.finish(attempt.id, implementer);
    await finishInspection(input);
    await finishPlayable();
    assert.equal((await migration.status()).approval.revision, 'r1');

    const fixed = await migration.start(delivery.id, implementer);
    await assert.rejects(migration.approveValidation(fixed.id, 'developer', reviewed.digest), /changed after review/);
    await migration.approveValidation(fixed.id, 'developer', (await migration.reviewValidation(fixed.id)).digest);
    const fixedBuild = await migration.runCheck(fixed.id, build.id, implementer);
    denyTestLaunch = true;
    const denied = await migration.runCheck(fixed.id, smoke.id, implementer);
    assert.equal(denied.error_code, 'EPERM');
    assert.equal(denied.failure_kind, 'launch-permission');
    assert.equal(denied.exit_code, null);
    assert.match(await readFile(join(destination, '_gems-output', denied.evidence.path), 'utf8'), /spawn EPERM/);
    assert.equal((await migration.status(true)).launch_block.id, denied.id);
    await assert.rejects(migration.runCheck(fixed.id, smoke.id, implementer), /--retry-launch/);
    await assert.rejects(migration.runCheck(fixed.id, build.id, implementer), /already recorded/);
    await writeFile(join(destination, input.paths[0]), 'changed-before-retry');
    await assert.rejects(migration.runCheck(fixed.id, smoke.id, implementer, true), /Candidate files changed during validation/);
    await writeFile(join(destination, input.paths[0]), input.id);
    denyTestLaunch = false;
    assert.equal((await migration.runCheck(fixed.id, smoke.id, implementer, true)).outcome, 'passed');
    await put(reportPath(fixed), reportFor(fixed, checks));
    await migration.finish(fixed.id, implementer);
    assert.equal((await migration.handoff()).passed, true);
    assert.ok((await migration.handoff()).artifacts.includes(fixedBuild.evidence.path));
    assert.equal((await migration.status()).attempts.find(item => item.id === fixed.id).check_runs
      .filter(run => run.check_id === build.id).length, 1);

    const blocked = await migration.start(delivery.id, implementer);
    await migration.approveValidation(blocked.id, 'developer', (await migration.reviewValidation(blocked.id)).digest);
    await migration.runCheck(blocked.id, build.id, implementer);
    denyTestLaunch = true;
    await migration.runCheck(blocked.id, smoke.id, implementer);
    assert.equal((await migration.runCheck(blocked.id, smoke.id, implementer, true)).error_code, 'EPERM');
    await assert.rejects(migration.runCheck(blocked.id, smoke.id, implementer, true), /Only one launch retry/);
    await put(reportPath(blocked), { ...reportFor(blocked, []), outcome: 'failed' });
    assert.match((await migration.finish(blocked.id, implementer)).repair_block.reason, /Launch of smoke was denied/);
    await assert.rejects(migration.replan('Change the executable path', orchestrator), /Launch of smoke was denied/);
    await assert.rejects(migration.allowRetry('Environment fixed', implementer), /belongs to gems-orchestrator/);
    await migration.allowRetry('Developer confirmed the launcher can start in the approved environment.', orchestrator);

    const severe = await migration.start(delivery.id, implementer);
    const failure = { action: 'replan', reason: 'A required dependency changes the approved strategy.' };
    await put(reportPath(severe), { ...reportFor(severe, []), outcome: 'failed', failure });
    await migration.finish(severe.id, implementer);
    await assert.rejects(migration.start(input.id, implementer), /requested replanning/);
    await assert.rejects(migration.replan(failure.reason, implementer), /belongs to gems-orchestrator/);
    assert.equal((await migration.replan(failure.reason, orchestrator)).phase, 'planning');
    await assert.rejects(migration.approve('r1', 'developer', (await migration.reviewPlan()).digest), /new revision/);
    await assert.rejects(migration.submitVerification(verifier), /handed off to verification first/);
  }, 'gems-final-validation');
});

test('requires preserving the diagnosed map, media and animation or explicitly approving exceptions', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, source, put, setup, diagnosis, plan } = await fixture(path, { separated: true });
    const migration = await Migration.load(destination);
    const orchestrator = 'gems-orchestrator';
    const implementer = 'gems-ue5-programmer-lead';
    const content = [
      { id: 'arena', kind: 'map', path: 'arena.json', bytes: '{"tiles":[0,3,1]}' },
      { id: 'unit-sprite', kind: 'asset', path: 'unit.png', bytes: 'original sprite bytes' },
      { id: 'unit-run', kind: 'animation', path: 'run.json', bytes: '{"frames":[0,1,2],"ms":48}' }
    ];
    for (const item of content) await writeFile(join(source, item.path), item.bytes);
    await put('migration-setup.json', setup);
    await put('migration-diagnosis.json', {
      ...diagnosis,
      authored_content: content.map(({ bytes, ...item }) => ({ ...item, sha256: createHash('sha256').update(bytes).digest('hex') }))
    });
    await migration.advance(orchestrator);

    const build = { id: 'import', kind: 'build', procedure: 'Load the stage dependencies', command: [process.execPath, '-e', ''] };
    const smoke = { id: 'play', kind: 'test', procedure: 'Check the stage layout and active animation', command: [
      process.execPath, '-e', 'const fs = require("node:fs"); const run = JSON.parse(fs.readFileSync("run-native.json")); ' +
      'process.exit(fs.readFileSync("arena.json", "utf8") === \'{"tiles":[0,3,1]}\' && run.frames.join() === "0,1,2" && run.ms === 48 ? 0 : 1)'
    ] };
    const observation = { id: 'playable', kind: 'playable-observation', procedure: 'Observe layout and animation in the editor' };
    const mapped = {
      ...plan, playable_validation_unit: 'arena', final_validation_unit: 'release',
      units: [
        { id: 'arena', depends_on: [], paths: ['arena.json', 'unit.png', 'run-native.json'], technical_checks: [observation] },
        { id: 'release', depends_on: ['arena'], paths: [], technical_checks: [build, smoke] }
      ],
      content_mappings: content.map(item => ({
        source_id: item.id, unit_id: 'arena',
        target: item.kind === 'animation' ? 'run-native.json' : item.path,
        mode: item.kind === 'animation' ? 'adapt' : 'copy', criterion_id: 'jumps'
      }))
    };
    const repository = 'migration-plan.json';
    await put(repository, { ...mapped, content_mappings: mapped.content_mappings.slice(0, 2) });
    await assert.rejects(migration.reviewPlan(), /Missing mappings for authored content: unit-run/);
    await put(repository, {
      ...mapped, units: [
        { ...mapped.units[0], paths: ['unit.png', 'run-native.json'] },
        { ...mapped.units[1], paths: ['arena.json'] }
      ],
      content_mappings: [{ ...mapped.content_mappings[0], unit_id: 'release' }, ...mapped.content_mappings.slice(1)]
    });
    await assert.rejects(migration.reviewPlan(), /must include preserved original content of kind map/);
    await put(repository, {
      ...mapped, content_mappings: [
        ...mapped.content_mappings.slice(0, 2),
        { source_id: 'unit-run', unit_id: 'arena', mode: 'exception', reason: 'Exclude the original run sequence.' }
      ]
    });
    const exception = await migration.reviewPlan();
    assert.match(renderPlanReview(exception), /Substitutions and exclusions requiring separate approval/);
    assert.match(renderPlanReview(exception), /Exclude the original run sequence/);
    await assert.rejects(migration.approve('r1', 'developer', exception.digest), /--accept-content-exceptions/);
    assert.equal((await migration.approve('r1', 'developer', exception.digest, true)).content_exceptions_accepted, true);

    await put(repository, mapped);
    await migration.approve('r1', 'developer', (await migration.reviewPlan()).digest);
    await migration.advance(orchestrator);
    await assert.rejects(migration.start('release', implementer), /waiting for: arena/);
    const attempt = await migration.start('arena', implementer);
    await writeFile(join(destination, 'arena.json'), content[0].bytes);
    await writeFile(join(destination, 'unit.png'), 'replacement sprite');
    await writeFile(join(destination, 'run-native.json'), '{"frames":[0,1,2],"ms":48,"native":true}');
    const evidence = 'observations/arena.txt';
    await put(evidence, 'Editor playthrough: the first arena used the original layout and played frames 0, 1, and 2.');
    await put(`attempts/${attempt.id}.json`, {
      kind: 'implementation', attempt_id: attempt.id, plan_revision: 'r1', unit_id: 'arena',
      outcome: 'passed', candidate_revision: 'playable',
      technical_checks: [{ ...observation, outcome: 'passed', evidence: [evidence] }]
    });
    await assert.rejects(migration.finish(attempt.id, implementer), /must preserve the original bytes of unit-sprite/);
    await writeFile(join(destination, 'unit.png'), content[1].bytes);
    await writeFile(join(source, 'run.json'), '{"frames":[2,0,1],"ms":80}');
    await assert.rejects(migration.finish(attempt.id, implementer), /Source content changed since diagnosis: run.json/);
    await writeFile(join(source, 'run.json'), content[2].bytes);
    await migration.finish(attempt.id, implementer);
    const release = await migration.start('release', implementer);
    assert.deepEqual(release.dependencies, { arena: attempt.id });
    await migration.approveValidation(release.id, 'developer', (await migration.reviewValidation(release.id)).digest);
    assert.equal((await migration.runCheck(release.id, build.id, implementer)).outcome, 'passed');
    assert.equal((await migration.runCheck(release.id, smoke.id, implementer)).outcome, 'passed');
  }, 'gems-authored-content');
});

test('stops repeated failed or abandoned attempts across revisions and reloads', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, put, setup, diagnosis, plan } = await fixture(path);
    let migration = await Migration.load(destination);
    const actor = 'engine-specialist';
    await put('migration-setup.json', setup);
    await put('migration-diagnosis.json', diagnosis);
    await migration.advance('orchestrator');
    await put('migration-plan.json', plan);
    await migration.approve('r1', 'developer');
    await migration.advance('orchestrator');
    let attempt = await migration.start('input', actor);
    await migration.abandon(attempt.id, 'Incomplete correction.', false, actor);
    await migration.replan('A new input binding is in scope.', 'orchestrator');
    await put('migration-plan.json', { ...plan, revision: 'r2' });
    await migration.approve('r2', 'developer');
    await migration.advance('orchestrator');
    attempt = await migration.start('input', actor);
    await put(`attempts/${attempt.id}.json`, {
      kind: 'implementation', attempt_id: attempt.id, plan_revision: 'r2', unit_id: 'input',
      outcome: 'failed', technical_checks: []
    });
    await migration.finish(attempt.id, actor);
    attempt = await migration.start('input', actor);
    await migration.abandon(attempt.id, 'Correction did not work.', false, actor);
    migration = await Migration.load(destination);
    assert.equal((await migration.resume()).repair_block.attempt_id, attempt.id);
    await assert.rejects(migration.start('input', actor), /Stopped after 3 unsuccessful attempts/);
    await assert.rejects(migration.replan('Try another revision', 'orchestrator'), /Stopped after 3 unsuccessful attempts/);
    await migration.allowRetry('Developer provided the correct input binding.', 'orchestrator');
    const next = await migration.start('input', actor);
    assert.equal(next.plan_revision, 'r2');
    assert.equal((await migration.abandon(next.id, 'Incomplete.', false, actor)).repair_block, undefined);
  }, 'gems-bounded-repairs');
});

test('walks the installed workflows, preserves approval across reloads and validates a delivery', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, source, put, setup, diagnosis, plan } = await fixture(path);
    let migration = await Migration.load(destination);
    assert.equal((await migration.status()).phase, 'diagnosis');
    const initial = await migration.history();
    const blockedHandoff = await migration.handoff();
    assert.equal(blockedHandoff.passed, false);
    assert.equal(blockedHandoff.recipient, 'Migration Planner');
    assert.match(blockedHandoff.blockers.join(), /Missing output artifact/);
    assert.deepEqual(await migration.history(), initial);
    assert.equal((await migration.advance('orchestrator')).passed, false);
    await put('migration-setup.json', { ...setup, source_path: '.' });
    await put('migration-diagnosis.json', diagnosis);
    assert.match((await migration.validate()).blockers.join(), /must not overlap/);
    await put('migration-setup.json', setup);
    await put('migration-diagnosis.json', { ...diagnosis, reference_scenarios: [] });
    assert.match((await migration.handoff()).blockers.join(), /reproducible reference scenario/);
    await put('migration-diagnosis.json', diagnosis);
    const readyHandoff = await migration.handoff();
    assert.equal(readyHandoff.passed, true);
    assert.equal(readyHandoff.next, 'planning');
    assert.deepEqual(readyHandoff.artifacts, ['migration-setup.json', 'migration-diagnosis.json']);
    assert.equal((await migration.status()).sequence, readyHandoff.sequence);
    assert.equal((await migration.status()).phase, 'diagnosis');
    assert.equal((await migration.advance('orchestrator')).next, 'planning');

    await put('migration-plan.json', plan);
    assert.equal((await migration.advance('orchestrator')).passed, false);
    await assert.rejects(migration.start('input', 'engine-specialist'), /Advance to implementation/);
    await migration.approve('r1', 'Edu');
    await put('migration-plan.json', { ...plan, strategy: 'Revised without changing the revision ID.' });
    assert.match((await migration.validate()).blockers.join(), /require approval/);
    await put('migration-plan.json', { ...plan, revision: 'r2' });
    await migration.approve('r2', 'Edu');

    migration = await Migration.load(destination);
    assert.equal((await migration.status()).approval.actor, 'Edu');
    await assert.rejects(migration.advance('orchestrator', 'diagnosis'), /current phase is planning/);
    assert.equal((await migration.advance('orchestrator')).next, 'implementation');
    await assert.rejects(migration.start('jump', 'engine-specialist'), /waiting for: input/);

    const starts = await Promise.allSettled([
      migration.start('input', 'engine-specialist'), migration.start('input', 'engine-specialist')
    ]);
    const open = starts.find(result => result.status === 'fulfilled').value;
    assert.equal(starts.filter(result => result.status === 'fulfilled').length, 1);
    await writeFile(join(destination, 'Input.cpp'), 'partial');
    migration = await Migration.load(destination);
    const recovery = await migration.resume();
    assert.equal(recovery.attempt.id, open.id);
    assert.deepEqual(recovery.changed_paths, ['Input.cpp']);
    await assert.rejects(migration.abandon(open.id, 'Review required', false, 'Edu'), /--reconciled/);
    await migration.abandon(open.id, 'Reviewed partial files and will finish in a new attempt', true, 'Edu');
    assert.equal(await readFile(join(destination, 'Input.cpp'), 'utf8'), 'partial');

    const finish = async (unit, file) => {
      const attempt = await migration.start(unit, 'engine-specialist');
      await writeFile(join(destination, file), `working ${unit}`);
      const reportPath = `attempts/${attempt.id}.json`;
      const report = {
        kind: 'implementation', attempt_id: attempt.id, unit_id: unit, plan_revision: 'r2',
        outcome: 'passed', candidate_revision: `${unit}-candidate`,
        technical_checks: [{ id: 'compile', procedure: 'Compiled the edited file', outcome: 'passed' }]
      };
      await put(reportPath, { ...report, technical_checks: [] });
      await assert.rejects(migration.finish(attempt.id, 'engine-specialist'), /technical checks must pass: compile/);
      await put(reportPath, report);
      await migration.finish(attempt.id, 'engine-specialist');
      return attempt;
    };
    await finish('input', 'Input.cpp');
    await finish('jump', 'Jump.cpp');
    await finish('input', 'Input.cpp');
    assert.match((await migration.validate()).blockers.join(), /passed current attempt: jump/);
    const candidate = await finish('jump', 'Jump.cpp');
    assert.equal((await migration.advance('orchestrator')).next, 'verification');

    const report = {
      kind: 'verification', plan_revision: 'r2', attempt_id: candidate.id, candidate_revision: 'jump-candidate',
      results: [
        { criterion_id: 'jumps', outcome: 'inconclusive', evidence: [], notes: 'Awaiting a run.' },
        { criterion_id: 'animation', outcome: 'inconclusive', evidence: [], notes: 'No capture.' }
      ]
    };
    await put('migration-verification.json', report);
    assert.match((await migration.advance('orchestrator')).blockers.join(), /Mandatory criterion jumps: inconclusive/);
    report.results[0].outcome = 'passed';
    assert.equal((await migration.status()).phase, 'verification');
    await put('migration-verification.json', report);
    assert.match((await migration.validate()).blockers.join(), /Missing evidence for passed criterion jumps/);
    report.results[0].evidence = ['jump-run.log'];
    await put('migration-verification.json', report);
    assert.match((await migration.validate()).blockers.join(), /Missing output artifact: jump-run.log/);
    await put('jump-run.log', 'Jump scenario passed.');
    await put('migration-verification.json', { ...report, attempt_id: open.id });
    assert.match((await migration.validate()).blockers.join(), /current candidate attempt/);
    await put('migration-verification.json', report);
    await writeFile(join(destination, 'Jump.cpp'), 'externally modified');
    assert.match((await migration.validate()).blockers.join(), /Candidate files changed/);
    await writeFile(join(destination, 'Jump.cpp'), 'working jump');
    assert.equal((await migration.advance('orchestrator')).next, 'complete');

    await installGems({ yes: true }, destination);
    assert.equal((await (await Migration.load(destination)).status()).phase, 'complete');
    const history = await migration.history();
    assert.deepEqual(history.map(event => event.sequence), history.map((_, index) => index + 1));
    assert.ok(history.some(event => event.type === 'attempt-abandoned' && event.attempt.plan_revision === 'r2'));
    assert.deepEqual(await migration.history('verification'), history.filter(event => event.phase === 'verification'));
    assert.equal(await readFile(join(source, 'project.godot'), 'utf8'), 'source fixture\n');
    await put('jump-run.log', 'Changed after delivery.');
    assert.match((await migration.validate()).blockers.join(), /evidence changed after completion/);
    assert.equal((await migration.handoff()).passed, false);
    const updated = await Migration.load(destination);
    assert.deepEqual(await updated.replan('Inventory the original stage after upgrading.', 'gems-orchestrator'), { phase: 'diagnosis' });
    // The reinstall enabled the source inventory and the environment record for the new diagnosis.
    assert.match((await updated.validate()).blockers.join(), /Run gems source scan/);
    assert.equal((await updated.scanSource('gems-source-analyst')).totals.authored, 0);
    await put('migration-diagnosis.json', { ...diagnosis, authored_content: [] });
    assert.match((await updated.validate()).blockers.join(), /Missing output artifact: migration-environment.json/);
    await put('migration-environment.json', {
      kind: 'environment', tools: [{ id: 'node', command: [process.execPath], version_args: ['--version'] }], checks: []
    });
    assert.match((await updated.validate()).blockers.join(), /Run gems env check/);
    assert.equal((await updated.checkEnvironment('gems-orchestrator')).passed, true);
    assert.equal((await updated.validate()).passed, true);
  }, 'gems-workflows');
});

test('preserves a previously accepted diagnosis without reference scenarios', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, put, setup, diagnosis, plan } = await fixture(path);
    const migration = await Migration.load(destination);
    await put('migration-setup.json', setup);
    const olderDiagnosis = { ...diagnosis };
    delete olderDiagnosis.reference_scenarios;
    await put('migration-diagnosis.json', olderDiagnosis);
    const current = await migration.state.current();
    const setupArtifact = await migration.artifacts.read('setup');
    const diagnosisArtifact = await migration.artifacts.read('diagnosis');
    await migration.state.commit(current, {
      ...current.state, phase: 'planning',
      diagnosis: { setup: setupArtifact.digest, diagnosis: diagnosisArtifact.digest, source_revision: diagnosis.source_revision }
    }, { type: 'phase-advanced', actor: 'orchestrator', next: 'planning' });
    await put('migration-plan.json', plan);
    await migration.approve('r1', 'developer');
    assert.equal((await migration.handoff()).passed, true);
  }, 'gems-older-diagnosis');
});

test('rejects cyclic or escaping units and restarts diagnosis if its inputs changed', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, put, setup, diagnosis, plan } = await fixture(path);
    const migration = await Migration.load(destination);
    await put('migration-setup.json', setup);
    await put('migration-diagnosis.json', diagnosis);
    await migration.advance('orchestrator');
    plan.units[0].depends_on = ['jump'];
    await put('migration-plan.json', plan);
    await assert.rejects(migration.approve('r1', 'Edu'), /Cyclic unit dependency/);
    plan.units[0].depends_on = [];
    plan.units[0].paths = ['../source/project.godot'];
    await put('migration-plan.json', plan);
    await assert.rejects(migration.approve('r1', 'Edu'), /Use a destination project file/);
    await put('migration-diagnosis.json', { ...diagnosis, source_revision: 'source-r2' });
    assert.deepEqual(await migration.replan('Source changed', 'Edu'), { phase: 'diagnosis' });
    assert.equal((await migration.advance('orchestrator')).next, 'planning');
  }, 'gems-contracts');
});
