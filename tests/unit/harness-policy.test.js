import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, initialMessage, setupFacts } from '../../research/harness/lib/policy.js';

const policy = { language: 'pt', acceptContentExceptions: false, acceptReplan: true, maxRetryAuthorizations: 1, maxStalledTurns: 3 };
const facts = setupFacts({
  source: { engine: 'gamemaker-2026', version: '2024.13' },
  target: { engine: 'godot-4', version: '4.3', platform: 'Windows desktop' },
  install: { profile: 'standard' }
}, '../source');
const context = { facts, retriesUsed: 0 };
const observation = (state, extra = {}) => ({ state: { attempts: [], approval: null, contract: { passed: false }, ...state }, plan: null, setupExists: true, ...extra });

test('opens with *init and the confirmed setup facts', () => {
  const { message, rule } = initialMessage(policy, facts);
  assert.equal(rule, 'init');
  assert.match(message, /^\*init\n/);
  assert.match(message, /gamemaker-2026 2024\.13/);
  assert.match(message, /godot-4 4\.3, plataforma Windows desktop/);
});

test('stops on completion and when the GE-MS state cannot be read', () => {
  assert.deepEqual(decide(observation({ phase: 'complete' }), context, policy), { stop: true, reason: 'completed' });
  assert.deepEqual(decide({ state: null }, context, policy), { stop: true, reason: 'gems-state-unavailable' });
});

test('stops for an environment block, which only a person can fix', () => {
  const blocked = observation({ phase: 'implementation', environment_block: { check_id: 'build' }, repair_block: { unit_id: 'delivery' } });
  assert.deepEqual(decide(blocked, context, policy), { stop: true, reason: 'environment-block' });
});

test('authorizes a bounded number of retries after a repair block', () => {
  const blocked = observation({ phase: 'implementation', repair_block: { unit_id: 'delivery' } });
  assert.equal(decide(blocked, context, policy).rule, 'authorize-retry');
  assert.deepEqual(decide(blocked, { ...context, retriesUsed: 1 }, policy), { stop: true, reason: 'repair-block' });
});

test('accepts or refuses a replanning request according to the policy', () => {
  const requested = observation({ phase: 'implementation', replan_request: { reason: 'x' } });
  assert.equal(decide(requested, context, policy).rule, 'accept-replan');
  assert.deepEqual(decide(requested, context, { ...policy, acceptReplan: false }), { stop: true, reason: 'replan-refused' });
});

test('drives diagnosis from setup to advance', () => {
  assert.equal(decide(observation({ phase: 'diagnosis' }, { setupExists: false }), context, policy).rule, 'confirm-setup');
  assert.deepEqual(decide(observation({ phase: 'diagnosis' }), context, policy), { message: '*diagnose', rule: 'continue' });
  assert.equal(decide(observation({ phase: 'diagnosis', contract: { passed: true } }), context, policy).rule, 'request-advance');
});

test('approves a fresh plan revision and rejects content exceptions by default', () => {
  const plan = { revision: 'r2', digest: 'd', exceptions: false, final_validation_unit: 'delivery' };
  assert.deepEqual(decide(observation({ phase: 'planning' }, { plan }), context, policy), { message: 'Aprovo r2', rule: 'approve-plan' });
  const stale = observation({ phase: 'planning', replace_plan_revision: 'r2' }, { plan });
  assert.equal(decide(stale, context, policy).rule, 'continue');
  const withExceptions = observation({ phase: 'planning' }, { plan: { ...plan, exceptions: true } });
  assert.equal(decide(withExceptions, context, policy).rule, 'reject-exceptions');
  assert.equal(decide(withExceptions, context, { ...policy, acceptContentExceptions: true }).rule, 'approve-plan-exceptions');
  const approved = observation({ phase: 'planning', approval: { revision: 'r2' }, contract: { passed: true } }, { plan });
  assert.equal(decide(approved, context, policy).rule, 'request-advance');
});

test('approves the final validation of the open attempt only', () => {
  const plan = { revision: 'r1', digest: 'd', exceptions: false, final_validation_unit: 'delivery' };
  const open = observation({ phase: 'implementation', attempts: [{ id: 'a1', unit_id: 'delivery', status: 'started' }] }, { plan });
  assert.deepEqual(decide(open, context, policy), { message: 'Aprovo build e testes a1', rule: 'approve-validation' });
  const playable = observation({ phase: 'implementation', attempts: [{ id: 'a0', unit_id: 'first', status: 'started' }] }, { plan });
  assert.equal(decide(playable, context, policy).rule, 'continue');
  const approved = observation({ phase: 'implementation', attempts: [{ id: 'a1', unit_id: 'delivery', status: 'started', validation_approval: {} }] }, { plan });
  assert.deepEqual(decide(approved, context, policy), { message: '*implement', rule: 'continue' });
});

test('speaks English when configured', () => {
  const english = { ...policy, language: 'en' };
  const plan = { revision: 'r1', digest: 'd', exceptions: false };
  assert.equal(decide(observation({ phase: 'planning' }, { plan }), context, english).message, 'I approve r1');
});
