import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { installGems } from '../../src/cli/commands/ge-ms-install.js';
import { Migration } from '../../src/ge-ms/migration.js';
import { renderPlanReview } from '../../src/ge-ms/plan-review.js';
import { executeTechnicalCheck } from '../../src/ge-ms/technical-checks.js';
import { bundleEvidence } from '../../src/ge-ms/evidence-runs.js';
import { codexUsage } from '../../src/ge-ms/assistants/codex-usage.js';
import { importUsage, readUsageRecords, summarizeUsageRecords } from '../../src/ge-ms/token-usage.js';
import { checkpointUsage, migrationUsageReport, trackUsage } from '../../src/ge-ms/automatic-usage.js';
import { withSandbox, writeFiles } from '../helpers/sandbox.js';

const node = process.execPath;
const orchestrator = 'ge-ms-orchestrator';
const implementer = 'ge-ms-ue5-programmer-lead';
const verifier = 'ge-ms-equivalence-verifier';

const setup = {
  kind: 'setup', source_path: '../source', source_engine: 'godot-4', source_version: '4.5.1',
  target_engine: 'unreal-5', target_version: '5.8.4', platform: 'Windows desktop'
};
const diagnosis = {
  kind: 'diagnosis', source_revision: 'source-r1', inventory: ['Player scene'],
  reference_scenarios: ['Jump from the floor with a single input'],
  coverage: [{ item: 'Jump input', status: 'supported', notes: 'Can be reimplemented' }], blockers: []
};
// The scenario fails while Input.cpp holds the text "bug".
const environment = (scenario = 'process.exit(require("node:fs").readFileSync("Input.cpp", "utf8") === "bug" ? 12 : 0)') => ({
  kind: 'environment', tools: [{ id: 'engine', command: [node], version_args: ['--version'] }],
  checks: [
    { id: 'release', kind: 'build', command: [node, '-e', 'console.log("fixture build");'] },
    { id: 'scenario', kind: 'test', command: [node, '-e', scenario] }
  ]
});
const inspect = { id: 'review', kind: 'inspection', procedure: 'Review the code mapping' };
const playable = { id: 'playable', kind: 'playable-observation', procedure: 'Play the first scene in the editor' };
const build = { id: 'build', kind: 'build', procedure: 'Build the package', uses: 'release' };
const smoke = { id: 'smoke', kind: 'test', procedure: 'Run the packaged scenario', uses: 'scenario' };
const input = { id: 'input', depends_on: [], paths: ['Input.cpp'], technical_checks: [inspect] };
const jump = { id: 'jump', depends_on: ['input'], paths: ['Jump.cpp'], technical_checks: [playable] };
const delivery = { id: 'delivery', depends_on: ['jump'], paths: [], technical_checks: [build, smoke] };
const plan = {
  kind: 'plan', revision: 'r1', strategy: 'Port the input and jump logic.',
  playable_validation_unit: 'jump', final_validation_unit: 'delivery', content_mappings: [], units: [input, jump, delivery],
  criteria: [
    { id: 'jumps', phase: 'verification', scenario: 'Press jump', method: 'Compare recorded movement', expected: 'Player leaves floor', required: true, tolerance: null },
    { id: 'animation', phase: 'verification', scenario: 'Press jump', method: 'Inspect capture', expected: 'Animation starts', required: false, tolerance: null }
  ]
};

async function fixture(root, { originals = {}, executeCheck } = {}) {
  const destination = join(root, 'destination');
  const source = join(root, 'source');
  await writeFiles(source, { 'project.godot': 'source fixture\n', ...originals });
  await writeFiles(destination, { 'Game.uproject': '{}\n' });
  await installGems({ yes: true, ide: 'none' }, destination);
  const put = (name, value) => writeFiles(join(destination, '_ge-ms-output'), { [name]: typeof value === 'string' ? value : JSON.stringify(value) });
  const { artifacts } = await Migration.load(destination);
  return { destination, source, put, migration: new Migration(artifacts, executeCheck) };
}

/** Complete the diagnosis phase; `records` replaces the default setup, environment or diagnosis. */
async function diagnose({ put, migration }, records = {}) {
  await put('migration-setup.json', records.setup ?? setup);
  await put('migration-environment.json', records.environment ?? environment());
  await put('migration-diagnosis.json', records.diagnosis ?? diagnosis);
  await migration.checkEnvironment(orchestrator);
  await migration.scanSource('ge-ms-source-analyst');
  assert.deepEqual((await migration.advance(orchestrator)).blockers, []);
}

async function approve({ put, migration }, data = plan) {
  await put('migration-plan.json', data);
  return migration.approve(data.revision, 'developer', (await migration.reviewPlan()).digest);
}

const reportFor = (attempt, technicalChecks, changes = {}) => ({
  kind: 'implementation', attempt_id: attempt.id, plan_revision: attempt.plan_revision, unit_id: attempt.unit_id,
  candidate_revision: `candidate-${attempt.id}`, outcome: 'passed', technical_checks: technicalChecks, ...changes
});

/** Implement the input or jump unit with its observation, up to a passed attempt. */
async function implement({ destination, put, migration }, unit, content = unit.id) {
  const attempt = await migration.start(unit.id, implementer);
  await writeFile(join(destination, unit.paths[0]), content);
  const evidence = `observations/${attempt.id}.txt`;
  await put(evidence, 'Editor playthrough: the stage loaded and the jump input moved the player.');
  await put(`attempts/${attempt.id}.json`, reportFor(attempt, unit.technical_checks.map(check => ({ ...check, outcome: 'passed', evidence: [evidence] }))));
  return migration.finish(attempt.id, implementer);
}

/** Open the final attempt with the developer's approval of its build and test. */
async function openDelivery({ migration }) {
  const attempt = await migration.start('delivery', implementer);
  await migration.approveValidation(attempt.id, 'developer', (await migration.reviewValidation(attempt.id)).digest);
  return attempt;
}

async function deliver(context) {
  const { put, migration } = context;
  const attempt = await openDelivery(context);
  const runs = [await migration.runCheck(attempt.id, 'build', implementer), await migration.runCheck(attempt.id, 'smoke', implementer)];
  await put(`attempts/${attempt.id}.json`, reportFor(attempt, [build, smoke].map(check => ({ ...check, outcome: 'passed' }))));
  return { runs, attempt: await migration.finish(attempt.id, implementer) };
}

test('attributes Codex usage to its attempt and counts a repeated import once', async () => {
  await withSandbox(async ({ path }) => {
    const context = await fixture(path);
    const { migration } = context;
    await diagnose(context, { setup: { ...setup, validation_profile: 'audit' } });
    await assert.rejects(approve(context), /audit validation profile/);
    await approve(context, { ...plan, validation_profile: 'audit' });
    await migration.advance(orchestrator);
    const attempt = await migration.start('input', implementer);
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
    const usage = summarizeUsageRecords(await readUsageRecords(migration.artifacts));
    assert.equal(usage.by_unit.input.runs, 1);
    assert.equal(usage.by_phase.implementation.observed_tokens.total_tokens, 100);
    assert.equal((await migration.status(true)).sequence, sequence);
  }, 'ge-ms-usage');
});

test('reviews the plan without approving it and rejects edits made under the same revision', async () => {
  await withSandbox(async ({ path }) => {
    const context = await fixture(path);
    const { put, migration } = context;
    await diagnose(context);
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
  }, 'ge-ms-plan-review');
});

test('reads only the selected session interval and excludes overlapping imports', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, migration } = await fixture(path);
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
    const usage = summarizeUsageRecords(await readUsageRecords(migration.artifacts), 'verification');
    assert.equal(usage.by_phase.verification.counted_runs, 0);
    assert.equal(usage.overlapping_imports.length, 2);
  }, 'ge-ms-session-usage');
});

test('automatically counts only tracked Codex logs and their subagents, by phase and at a durable checkpoint', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, migration: realMigration } = await fixture(path);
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
      assert.equal(JSON.parse(await readFile(join(destination, '_ge-ms-output', checkpoint.path), 'utf8')).event_sequence, 2);

      const report = await migrationUsageReport(migration, 'planning', Date.parse('2026-11-29T15:00:30Z'));
      assert.equal(report.total.observed_tokens.total_tokens, 74);
      assert.equal(report.by_phase.planning.observed_tokens.total_tokens, 62);
      assert.equal(report.tracking.tracked_threads, 1);
      assert.equal(report.tracking.subagent_sessions, 1);
      assert.equal(report.by_phase.diagnosis, undefined);

      // GE-MS also tracks the subagent when it runs a command itself; its tokens still count once.
      await trackUsage(migration.artifacts, { assistant: 'codex', session: child });
      const both = await migrationUsageReport(migration, 'planning', Date.parse('2026-11-29T15:00:30Z'));
      assert.equal(both.total.observed_tokens.total_tokens, 74);
      assert.deepEqual([both.tracking.tracked_threads, both.tracking.subagent_sessions], [2, 0]);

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
  }, 'ge-ms-auto-usage');
});

test('binds bundled evidence files to the candidate and plan', async () => {
  await withSandbox(async ({ path }) => {
    const { put, migration: { artifacts } } = await fixture(path);
    await put('summary.json', { passed: true });
    const run = await bundleEvidence(artifacts, 'packaged-smoke', {
      scenario: 'Launch and play', revision: 'r1', candidate: 'candidate-a', file: ['summary.json']
    });
    await artifacts.evidence([run.path], undefined, { revision: 'r1', candidate: 'candidate-a' });
    await assert.rejects(artifacts.evidence([run.path], undefined, { revision: 'r1', candidate: 'candidate-b' }), /does not match/);
    await put('summary.json', { passed: false });
    await assert.rejects(artifacts.evidence([run.path]), /Evidence run file changed/);
  }, 'ge-ms-evidence-run');
});

test('refuses plans that skip the early playable stage or spread the build and test', async () => {
  await withSandbox(async ({ path }) => {
    const context = await fixture(path);
    await diagnose(context);
    const refuses = async (changes, reason) => {
      await context.put('migration-plan.json', { ...plan, ...changes });
      await assert.rejects(context.migration.reviewPlan(), reason);
    };
    await refuses({ playable_validation_unit: undefined }, /Declare an early playable validation unit/);
    await refuses({ final_validation_unit: undefined }, /requires a separate final validation unit/);
    await refuses({ content_mappings: undefined }, /Record content_mappings in the plan/);
    await refuses({ units: [input, jump, { ...delivery, depends_on: ['input'] }] }, /depend on every other unit/);
    await refuses({ units: [{ ...input, technical_checks: [build] }, jump, delivery] }, /Schedule build check build only in final validation/);
    await refuses({ units: [input, { ...jump, technical_checks: [playable, smoke] }, delivery] }, /Schedule test check smoke only in final validation/);
    await refuses({ units: [input, jump, { ...delivery, technical_checks: [build, smoke, { ...smoke, id: 'duplicate-test' }] }] }, /must include exactly one test check/);
    const unrelated = { ...input, id: 'expansion', paths: ['AnotherLevel.cpp'] };
    await refuses({ units: [input, jump, unrelated, { ...delivery, depends_on: ['jump', unrelated.id] }] }, /must depend on playable validation unit/);
    await refuses({ units: [{ ...input, depends_on: ['jump'] }, jump, delivery] }, /Cyclic unit dependency/);
    await refuses({ units: [{ ...input, paths: ['../source/project.godot'] }, jump, delivery] }, /Use a destination project file/);
  }, 'ge-ms-plan-contract');
});

test('separates execution, approval, verification and replanning between the roles', async () => {
  await withSandbox(async ({ path }) => {
    let denyLaunch = false;
    const context = await fixture(path, {
      executeCheck: (artifacts, run, command) => executeTechnicalCheck(artifacts, run, command, denyLaunch && run.check_id === 'smoke'
        ? () => { throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }); } : undefined)
    });
    const { destination, put, migration } = context;
    const write = content => writeFile(join(destination, 'Input.cpp'), content);
    await diagnose(context);
    await approve(context);
    await assert.rejects(migration.advance(implementer), /belongs to ge-ms-orchestrator/);
    await migration.advance(orchestrator);
    await assert.rejects(migration.start('input', orchestrator), /Only the destination Engine Specialist/);
    await assert.rejects(migration.start('input', 'ge-ms-ue5-architect'), /Only the destination Engine Specialist/);
    await assert.rejects(migration.start('delivery', implementer), /waiting for: jump/);

    await implement(context, input, 'bug');
    const played = await migration.start('jump', implementer);
    await assert.rejects(migration.runCheck(played.id, 'build', implementer), /only in the open final validation attempt/);
    await assert.rejects(migration.reviewValidation(played.id), /only in the open final validation attempt/);
    await put(`attempts/${played.id}.json`, reportFor(played, [{ ...playable, outcome: 'passed' }]));
    await assert.rejects(migration.finish(played.id, orchestrator), /belongs to ge-ms-ue5-programmer-lead/);
    await assert.rejects(migration.finish(played.id, implementer), /Validation checks need evidence: playable/);
    await assert.rejects(migration.abandon(played.id, 'Observe again.', false, implementer), /belongs to ge-ms-orchestrator/);
    await migration.abandon(played.id, 'Observe again.', false, orchestrator);
    await implement(context, jump);
    assert.match((await migration.handoff()).blockers.join(), /passed current attempt: delivery/);

    const attempt = await migration.start('delivery', implementer);
    await put(`attempts/${attempt.id}.json`, reportFor(attempt, [build, smoke].map(check => ({ ...check, outcome: 'passed' }))));
    await assert.rejects(migration.finish(attempt.id, implementer), /Run these validation checks through GE-MS/);
    await assert.rejects(migration.runCheck(attempt.id, 'build', orchestrator), /belongs to ge-ms-ue5-programmer-lead/);
    await assert.rejects(migration.runCheck(attempt.id, 'smoke', implementer), /Finish the approved build/);
    await assert.rejects(migration.runCheck(attempt.id, 'build', implementer), /require explicit approval/);
    const reviewed = await migration.reviewValidation(attempt.id);
    assert.deepEqual(reviewed.checks.map(check => check.command), environment().checks.map(check => check.command));
    await write('changed-before-approval');
    await assert.rejects(migration.approveValidation(attempt.id, 'developer', reviewed.digest), /changed after review/);
    await write('bug');
    await migration.approveValidation(attempt.id, 'developer', reviewed.digest);
    await write('changed-after-approval');
    await assert.rejects(migration.runCheck(attempt.id, 'build', implementer), /require explicit approval/);
    await write('bug');
    const run = await migration.runCheck(attempt.id, 'build', implementer);
    assert.match(await readFile(join(destination, '_ge-ms-output', run.evidence.path), 'utf8'), /fixture build/);
    await assert.rejects(migration.runCheck(attempt.id, 'build', implementer), /already recorded/);
    await write('changed-during-validation');
    await assert.rejects(migration.runCheck(attempt.id, 'smoke', implementer), /Candidate files changed during validation/);
    await write('bug');
    assert.equal((await migration.runCheck(attempt.id, 'smoke', implementer)).exit_code, 12);
    const failed = reportFor(attempt, [{ ...build, outcome: 'passed' }, { ...smoke, outcome: 'failed' }], { outcome: 'failed' });
    await put(`attempts/${attempt.id}.json`, failed);
    await assert.rejects(migration.finish(attempt.id, implementer), /needs an autofix or replanning/);
    await put(`attempts/${attempt.id}.json`, { ...failed, failure: { action: 'autofix', reason: 'Correct the input condition.' } });
    await migration.finish(attempt.id, implementer);
    await implement(context, input);
    await implement(context, jump);
    assert.equal((await migration.status()).approval.revision, 'r1');

    // A launch the machine denies is an environment failure: it ends the attempt and waits for ge-ms env check.
    denyLaunch = true;
    const denied = await openDelivery(context);
    await assert.rejects(migration.approveValidation(denied.id, 'developer', reviewed.digest), /changed after review/);
    await migration.runCheck(denied.id, 'build', implementer);
    const launch = await migration.runCheck(denied.id, 'smoke', implementer);
    assert.deepEqual([launch.error_code, launch.failure_kind, launch.failure_class, launch.exit_code], ['EPERM', 'launch-permission', 'environment', null]);
    assert.match(await readFile(join(destination, '_ge-ms-output', launch.evidence.path), 'utf8'), /spawn EPERM/);
    await assert.rejects(migration.runCheck(denied.id, 'smoke', implementer), /failed, or already recorded/);
    await put(`attempts/${denied.id}.json`, reportFor(denied, [], { outcome: 'failed' }));
    assert.equal((await migration.finish(denied.id, implementer)).environment_block.check_id, 'smoke');
    await assert.rejects(migration.replan('Change the executable path', orchestrator), /Environment failure in smoke/);
    denyLaunch = false;
    await migration.checkEnvironment(orchestrator);

    const { attempt: fixed, runs } = await deliver(context);
    const handoff = await migration.handoff();
    assert.equal(handoff.passed, true);
    assert.ok(handoff.artifacts.includes(runs[0].evidence.path));
    assert.equal((await migration.status()).attempts.find(item => item.id === fixed.id).check_runs.length, 2);

    const severe = await migration.start('delivery', implementer);
    const failure = { action: 'replan', reason: 'A required dependency changes the approved strategy.' };
    await put(`attempts/${severe.id}.json`, reportFor(severe, [], { outcome: 'failed', failure }));
    await migration.finish(severe.id, implementer);
    await assert.rejects(migration.start('input', implementer), /requested replanning/);
    await assert.rejects(migration.replan(failure.reason, implementer), /belongs to ge-ms-orchestrator/);
    assert.equal((await migration.replan(failure.reason, orchestrator)).phase, 'planning');
    await assert.rejects(approve(context), /new revision/);
    await assert.rejects(migration.submitVerification(verifier), /handed off to verification first/);
  }, 'ge-ms-final-validation');
});

test('requires preserving the diagnosed map, media and animation or explicitly approving exceptions', async () => {
  await withSandbox(async ({ path }) => {
    const content = [
      { id: 'arena', kind: 'map', path: 'arena.json', bytes: '{"tiles":[0,3,1]}' },
      { id: 'unit-png', kind: 'asset', path: 'unit.png', bytes: 'original sprite bytes' },
      { id: 'unit-run', kind: 'animation', path: 'run.json', bytes: '{"frames":[0,1,2],"ms":48}' }
    ];
    const context = await fixture(path, { originals: Object.fromEntries(content.map(item => [item.path, item.bytes])) });
    const { destination, source, put, migration } = context;
    await diagnose(context, {
      environment: environment('const fs = require("node:fs"); const run = JSON.parse(fs.readFileSync("run-native.json")); ' +
        'process.exit(fs.readFileSync("arena.json", "utf8") === \'{"tiles":[0,3,1]}\' && run.frames.join() === "0,1,2" && run.ms === 48 ? 0 : 1)'),
      diagnosis: { ...diagnosis, authored_content: content.map(({ bytes, ...item }) => ({ ...item, sha256: createHash('sha256').update(bytes).digest('hex') })) }
    });
    const arena = { id: 'arena', depends_on: [], paths: ['arena.json', 'unit.png', 'run-native.json'], technical_checks: [playable] };
    const release = { ...delivery, depends_on: ['arena'] };
    const mappings = content.map(({ id, kind, path }) => ({
      source_id: id, unit_id: 'arena', criterion_id: 'jumps', ...(kind === 'animation' ? { target: 'run-native.json', mode: 'adapt' } : { target: path, mode: 'copy' })
    }));
    const mapped = { ...plan, playable_validation_unit: 'arena', units: [arena, release], content_mappings: mappings };
    await assert.rejects(approve(context, { ...mapped, content_mappings: mappings.slice(0, 2) }), /Missing mappings for authored content: unit-run/);
    await assert.rejects(approve(context, {
      ...mapped, units: [{ ...arena, paths: ['unit.png', 'run-native.json'] }, { ...release, paths: ['arena.json'] }],
      content_mappings: [{ ...mappings[0], unit_id: 'delivery' }, ...mappings.slice(1)]
    }), /must include preserved original content of kind map/);
    await assert.rejects(approve(context, {
      ...mapped, content_mappings: [...mappings.slice(0, 2), { source_id: 'unit-run', unit_id: 'arena', mode: 'exception', reason: 'Exclude the original run sequence.' }]
    }), /--accept-content-exceptions/);
    const exception = await migration.reviewPlan();
    assert.match(renderPlanReview(exception), /Substitutions and exclusions requiring separate approval/);
    assert.match(renderPlanReview(exception), /Exclude the original run sequence/);
    assert.equal((await migration.approve('r1', 'developer', exception.digest, true)).content_exceptions_accepted, true);

    await approve(context, mapped);
    await migration.advance(orchestrator);
    const attempt = await migration.start('arena', implementer);
    await writeFiles(destination, { 'arena.json': content[0].bytes, 'unit.png': 'replacement sprite', 'run-native.json': '{"frames":[0,1,2],"ms":48,"native":true}' });
    await put('observations/arena.txt', 'Editor playthrough: the first arena used the original layout and played frames 0, 1, and 2.');
    await put(`attempts/${attempt.id}.json`, reportFor(attempt, [{ ...playable, outcome: 'passed', evidence: ['observations/arena.txt'] }]));
    await assert.rejects(migration.finish(attempt.id, implementer), /must preserve the original bytes of unit-png: unit\.png/);
    await writeFile(join(destination, 'unit.png'), content[1].bytes);
    await writeFile(join(source, 'run.json'), '{"frames":[2,0,1],"ms":80}');
    await assert.rejects(migration.finish(attempt.id, implementer), /Source content changed since diagnosis: run.json/);
    await writeFile(join(source, 'run.json'), content[2].bytes);
    await migration.finish(attempt.id, implementer);
    const { runs, attempt: delivered } = await deliver(context);
    assert.deepEqual(delivered.dependencies, { arena: attempt.id });
    assert.deepEqual(runs.map(run => run.outcome), ['passed', 'passed']);
    assert.equal((await migration.advance(orchestrator)).next, 'verification');
  }, 'ge-ms-authored-content');
});

test('stops repeated failed or abandoned attempts across revisions and reloads', async () => {
  await withSandbox(async ({ path }) => {
    const context = await fixture(path);
    let { migration } = context;
    await diagnose(context);
    await approve(context);
    await migration.advance(orchestrator);
    let attempt = await migration.start('input', implementer);
    await migration.abandon(attempt.id, 'Incomplete correction.', false, orchestrator);
    await migration.replan('A new input binding is in scope.', orchestrator);
    await approve(context, { ...plan, revision: 'r2' });
    await migration.advance(orchestrator);
    attempt = await migration.start('input', implementer);
    await context.put(`attempts/${attempt.id}.json`, reportFor(attempt, [], { outcome: 'failed' }));
    await migration.finish(attempt.id, implementer);
    attempt = await migration.start('input', implementer);
    await migration.abandon(attempt.id, 'Correction did not work.', false, orchestrator);
    migration = await Migration.load(context.destination);
    assert.equal((await migration.resume()).repair_block.attempt_id, attempt.id);
    await assert.rejects(migration.start('input', implementer), /Stopped after 3 unsuccessful attempts/);
    await assert.rejects(migration.replan('Try another revision', orchestrator), /Stopped after 3 unsuccessful attempts/);
    await assert.rejects(migration.allowRetry('Bindings fixed', implementer), /belongs to ge-ms-orchestrator/);
    await migration.allowRetry('Developer provided the correct input binding.', orchestrator);
    const next = await migration.start('input', implementer);
    assert.equal(next.plan_revision, 'r2');
    assert.equal((await migration.abandon(next.id, 'Incomplete.', false, orchestrator)).repair_block, undefined);
  }, 'ge-ms-bounded-repairs');
});

test('walks the phases, preserves approval across reloads and validates a delivery', async () => {
  await withSandbox(async ({ path }) => {
    const context = await fixture(path);
    const { destination, source, put } = context;
    let { migration } = context;
    const blockers = async () => (await migration.validate()).blockers.join();
    const initial = await migration.history();
    const blockedHandoff = await migration.handoff();
    assert.deepEqual([blockedHandoff.phase, blockedHandoff.passed, blockedHandoff.recipient], ['diagnosis', false, 'Migration Planner']);
    assert.match(blockedHandoff.blockers.join(), /Missing output artifact/);
    assert.deepEqual(await migration.history(), initial);
    assert.equal((await migration.advance(orchestrator)).passed, false);
    await put('migration-setup.json', { ...setup, source_path: '.' });
    await put('migration-diagnosis.json', diagnosis);
    assert.match(await blockers(), /must not overlap/);
    await put('migration-setup.json', setup);
    await put('migration-diagnosis.json', { ...diagnosis, reference_scenarios: [] });
    assert.match(await blockers(), /reproducible reference scenario/);
    await diagnose(context);
    assert.equal((await migration.status()).phase, 'planning');

    await put('migration-plan.json', plan);
    assert.equal((await migration.advance(orchestrator)).passed, false);
    await assert.rejects(migration.start('input', implementer), /Advance to implementation/);
    await approve(context);
    await put('migration-plan.json', { ...plan, strategy: 'Revised without changing the revision ID.' });
    assert.match(await blockers(), /require approval/);
    await approve(context, { ...plan, revision: 'r2' });

    migration = context.migration = await Migration.load(destination);
    assert.deepEqual([(await migration.status()).approval.revision, (await migration.status()).approval.actor], ['r2', 'developer']);
    await assert.rejects(migration.advance(orchestrator, 'diagnosis'), /current phase is planning/);
    assert.equal((await migration.advance(orchestrator)).next, 'implementation');

    const starts = await Promise.allSettled([migration.start('input', implementer), migration.start('input', implementer)]);
    const [{ value: open }, ...others] = starts.filter(result => result.status === 'fulfilled');
    assert.equal(others.length, 0);
    await writeFile(join(destination, 'Input.cpp'), 'partial');
    migration = context.migration = await Migration.load(destination);
    const recovery = await migration.resume();
    assert.equal(recovery.attempt.id, open.id);
    assert.deepEqual(recovery.changed_paths, ['Input.cpp']);
    await put(`attempts/${open.id}.json`, reportFor(open, []));
    await assert.rejects(migration.finish(open.id, implementer), /technical checks must pass: review/);
    await assert.rejects(migration.abandon(open.id, 'Review required', false, orchestrator), /--reconciled/);
    await migration.abandon(open.id, 'Reviewed partial files and will finish in a new attempt', true, orchestrator);
    assert.equal(await readFile(join(destination, 'Input.cpp'), 'utf8'), 'partial');

    await implement(context, input);
    await implement(context, jump);
    await implement(context, input);
    assert.match(await blockers(), /passed current attempt: jump, delivery/);
    await implement(context, jump);
    const { attempt: candidate } = await deliver(context);
    assert.equal((await migration.advance(orchestrator)).next, 'verification');

    const report = {
      kind: 'verification', plan_revision: 'r2', attempt_id: candidate.id, candidate_revision: candidate.candidate_revision,
      results: [
        { criterion_id: 'jumps', outcome: 'inconclusive', evidence: [], notes: 'Awaiting a run.' },
        { criterion_id: 'animation', outcome: 'inconclusive', evidence: [], notes: 'No capture.' }
      ]
    };
    const submit = async () => {
      await put('migration-verification.json', report);
      await migration.submitVerification(verifier);
    };
    await submit();
    assert.match((await migration.advance(orchestrator)).blockers.join(), /Mandatory criterion jumps: inconclusive/);
    report.results[0].outcome = 'passed';
    await put('migration-verification.json', report);
    assert.match(await blockers(), /Verifier must submit this exact report/);
    await assert.rejects(migration.submitVerification(orchestrator), /belongs to ge-ms-equivalence-verifier/);
    await submit();
    assert.match(await blockers(), /Missing evidence for passed criterion jumps/);
    report.results[0].evidence = ['jump-run.log'];
    await submit();
    assert.match(await blockers(), /Missing output artifact: jump-run.log/);
    await put('jump-run.log', 'Jump scenario passed.');
    await put('migration-verification.json', { ...report, attempt_id: open.id });
    await assert.rejects(migration.submitVerification(verifier), /current candidate attempt/);
    await put('migration-verification.json', report);
    await writeFile(join(destination, 'Jump.cpp'), 'externally modified');
    assert.match(await blockers(), /Candidate files changed/);
    await writeFile(join(destination, 'Jump.cpp'), 'jump');
    assert.equal((await migration.advance(orchestrator)).next, 'complete');

    await installGems({ yes: true }, destination);
    assert.equal((await (await Migration.load(destination)).status()).phase, 'complete');
    const history = await migration.history();
    assert.deepEqual(history.map(event => event.sequence), history.map((_, index) => index + 1));
    assert.ok(history.some(event => event.type === 'attempt-abandoned' && event.attempt.plan_revision === 'r2'));
    assert.deepEqual(await migration.history('verification'), history.filter(event => event.phase === 'verification'));
    assert.equal(await readFile(join(source, 'project.godot'), 'utf8'), 'source fixture\n');
    await put('jump-run.log', 'Changed after delivery.');
    assert.match(await blockers(), /evidence changed after completion/);
    assert.equal((await migration.handoff()).passed, false);
  }, 'ge-ms-workflows');
});

test('refuses a migration started by a version without the destination baseline but keeps its history readable', async () => {
  await withSandbox(async ({ path }) => {
    const { destination, migration } = await fixture(path);
    const file = join(destination, '_ge-ms', '_state', 'history', '000000000001.json');
    const event = JSON.parse(await readFile(file, 'utf8'));
    delete event.state.destination_baseline;
    await writeFile(file, JSON.stringify(event));
    await installGems({ yes: true }, destination);
    for (const command of ['status', 'next', 'resume', 'validate']) {
      await assert.rejects(migration[command](), /started by an earlier GE-MS version/, command);
    }
    assert.deepEqual((await migration.history()).map(({ type }) => type), ['initialized']);
  }, 'ge-ms-earlier-version');
});

test('returns to diagnosis when its inputs changed before a new plan', async () => {
  await withSandbox(async ({ path }) => {
    const context = await fixture(path);
    await diagnose(context);
    await context.put('migration-diagnosis.json', { ...diagnosis, source_revision: 'source-r2' });
    await assert.rejects(approve(context), /Setup or diagnosis changed/);
    assert.deepEqual(await context.migration.replan('Source changed', orchestrator), { phase: 'diagnosis' });
    assert.equal((await context.migration.advance(orchestrator)).next, 'planning');
  }, 'ge-ms-contracts');
});

test('returns a failed verdict to the Migration Planner and refuses a plan that does not answer it', async () => {
  await withSandbox(async ({ path }) => {
    const context = await fixture(path);
    const { put, migration } = context;
    await diagnose(context);
    await approve(context);
    await migration.advance(orchestrator);
    await implement(context, input);
    await implement(context, jump);
    const { attempt: candidate } = await deliver(context);
    await migration.advance(orchestrator);
    await put('migration-verification.json', {
      kind: 'verification', plan_revision: 'r1', attempt_id: candidate.id, candidate_revision: candidate.candidate_revision,
      results: [
        { criterion_id: 'jumps', outcome: 'failed', evidence: [], notes: 'The player stays on the floor.' },
        { criterion_id: 'animation', outcome: 'failed', evidence: [], notes: 'No animation.' }
      ]
    });
    await migration.submitVerification(verifier);

    // Only the mandatory criterion asks for a new plan, and the verdict stands until the Orchestrator records it.
    const request = (await migration.status()).replan_request;
    assert.deepEqual([request.actor, request.reason], [verifier, 'jumps: The player stays on the floor.']);
    const returned = await migration.next();
    assert.deepEqual([returned.agent, returned.waits_for_developer], [orchestrator, true]);
    assert.match(returned.cli[0], /ge-ms replan/);
    await assert.rejects(migration.submitVerification(verifier), /Replanning requested by ge-ms-equivalence-verifier/);
    await migration.replan('The jump diverges', orchestrator);

    const planning = await migration.next();
    assert.equal(planning.agent, 'ge-ms-migration-planner');
    assert.match(planning.blockers.join(), /migration-verification\.json/);
    await assert.rejects(approve(context), /keeps every unit and the failed criteria: jumps/);
    await assert.rejects(approve(context, { ...plan, revision: 'r2' }), /keeps every unit and the failed criteria: jumps/);
    const corrected = [input, { ...jump, description: 'Apply the jump impulse on key press.' }, delivery];
    await assert.rejects(approve(context, { ...plan, units: corrected }), /new revision/);
    await put('migration-plan.json', { ...plan, revision: 'r2', criteria: plan.criteria.map(item => ({ ...item, method: 'Measure the height' })) });
    assert.equal((await migration.reviewPlan()).plan.revision, 'r2');

    assert.deepEqual((await approve(context, { ...plan, revision: 'r2', units: corrected })).carried_units, ['input']);
    await migration.advance(orchestrator);
    assert.deepEqual([(await migration.next()).agent, (await migration.next()).unit], [implementer, 'jump']);
  }, 'ge-ms-failed-verdict');
});
