import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextAction } from '../../src/gems/next-action.js';

const lead = 'gems-godot-gdscript-lead';
const base = (state, extra = {}) => ({
  state: { attempts: [], approval: null, ...state }, contract: { passed: false, blockers: ['blocked'] }, lead,
  setupExists: true, diagnosisExists: true, environment: { required: true, current: true, passed: true },
  inventory: { required: true, recorded: true }, plan: null, ...extra
});
const plan = {
  data: {
    revision: 'r1', final_validation_unit: 'delivery',
    units: [{ id: 'first', depends_on: [] }, { id: 'delivery', depends_on: ['first'] }]
  }
};

test('walks the diagnosis from setup to the handoff', () => {
  assert.equal(nextAction(base({ phase: 'diagnosis' }, { setupExists: false })).command, '*init');
  assert.equal(nextAction(base({ phase: 'diagnosis' }, { environment: { required: true, current: false } })).capability, 'verify-environment');
  assert.deepEqual(nextAction(base({ phase: 'diagnosis' }, { inventory: { required: true, recorded: false } })).cli, ['gems source scan']);
  const diagnose = nextAction(base({ phase: 'diagnosis' }, { diagnosisExists: false }));
  assert.deepEqual([diagnose.agent, diagnose.capability], ['gems-source-analyst', 'diagnose-behavior']);
  assert.deepEqual(nextAction(base({ phase: 'diagnosis' })).blockers, ['blocked']);
  const ready = nextAction(base({ phase: 'diagnosis' }, { contract: { passed: true, blockers: [] } }));
  assert.equal(ready.waits_for_developer, true);
  assert.deepEqual(ready.cli, ['gems handoff', 'gems advance --phase diagnosis --actor gems-orchestrator']);
});

test('routes planning between the planner and the developer', () => {
  assert.equal(nextAction(base({ phase: 'planning' }, { plan: { error: 'Missing output artifact: migration-plan.json.' } })).agent, 'gems-migration-planner');
  assert.match(nextAction(base({ phase: 'planning', replace_plan_revision: 'r1' }, { plan })).action, /new plan revision; r1 was replaced/);
  assert.equal(nextAction(base({ phase: 'planning' }, { plan })).command, '*review');
  assert.match(nextAction(base({ phase: 'planning', approval: { revision: 'r1' } }, { plan, contract: { passed: true } })).cli[1], /advance --phase planning/);
});

test('names the ready unit, the open attempt and the final approval during implementation', () => {
  const start = nextAction(base({ phase: 'implementation' }, { plan }));
  assert.deepEqual([start.agent, start.unit, start.cli], [lead, 'first', [`gems attempt start --unit first --actor ${lead}`]]);
  const working = nextAction(base({ phase: 'implementation', attempts: [{ id: 'a1', unit_id: 'first', status: 'started' }] }, { plan }));
  assert.deepEqual([working.capability, working.attempt], ['port-unit', 'a1']);
  const passed = { id: 'a1', unit_id: 'first', status: 'passed', dependencies: {} };
  const final = nextAction(base({ phase: 'implementation', attempts: [passed] }, { plan }));
  assert.deepEqual([final.unit, final.capability], ['delivery', 'deliver-candidate']);
  const approval = nextAction(base({ phase: 'implementation', attempts: [passed, { id: 'a2', unit_id: 'delivery', status: 'started' }] }, { plan }));
  assert.deepEqual([approval.command, approval.waits_for_developer], ['*review-validation', true]);
  const run = nextAction(base({ phase: 'implementation', attempts: [passed, { id: 'a2', unit_id: 'delivery', status: 'started', validation_approval: {} }] }, { plan }));
  assert.equal(run.cli.length, 3);
});

test('puts blocks and replanning in front of the developer', () => {
  const environment = nextAction(base({ phase: 'implementation', environment_block: { check_id: 'build', reason: 'No export template.' } }, { plan }));
  assert.deepEqual([environment.capability, environment.cli], ['route-failure', ['gems env check']]);
  assert.match(nextAction(base({ phase: 'implementation', repair_block: { unit_id: 'first' } }, { plan })).action, /repair block on first/);
  assert.match(nextAction(base({ phase: 'implementation', replan_request: { reason: 'new scope' } }, { plan })).action, /new scope/);
  assert.equal(nextAction(base({ phase: 'verification' })).agent, 'gems-equivalence-verifier');
  assert.equal(nextAction(base({ phase: 'complete' })).role, 'Desenvolvedor');
});
