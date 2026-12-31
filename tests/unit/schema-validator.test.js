import assert from 'node:assert/strict';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getValidator } from '../../tools/validator/validator.js';

const fixtures = fileURLToPath(new URL('../fixtures/', import.meta.url));
let validator;
before(async () => {
  validator = await getValidator();
});

test('accepts the valid agent and workflow fixtures and rejects the broken ones', async () => {
  for (const schema of ['agent', 'workflow']) {
    assert.deepEqual((await validator.validateFile(schema, join(fixtures, `valid-${schema}.yaml`))).errors, []);
    const broken = await validator.validateFile(schema, join(fixtures, `invalid-${schema}.yaml`));
    assert.equal(broken.valid, false);
    assert.ok(broken.errors.length >= 2, broken.errors.join('; '));
  }
});

test('rejects agents with a wrong installed path, a trigger with asterisk or an unknown field', () => {
  const agent = {
    metadata: { id: '_ge-ms/migration/agents/x.md', name: 'XX', title: 'X Agent', icon: '🤖', module: 'migration' },
    persona: { role: 'Tester', identity: 'x'.repeat(60) },
    menu: [{ trigger: 'ping', description: 'answer' }]
  };
  const errors = changes => validator.validate('agent', { ...agent, ...changes }).errors.join();
  assert.equal(errors({}), '');
  assert.match(errors({ metadata: { ...agent.metadata, id: 'totally/wrong.txt' } }), /\/metadata\/id/);
  assert.match(errors({ menu: [{ trigger: '*ping', description: 'answer' }] }), /\/menu\/0\/trigger/);
  assert.match(errors({ menu: undefined }), /menu/);
  assert.match(errors({ memories: [] }), /additional properties.*memories/);
});

test('reports unreadable files and unknown schemas', async () => {
  assert.match((await validator.validateFile('agent', join(fixtures, 'missing.yaml'))).errors[0], /Failed to load YAML/);
  assert.throws(() => validator.validate('nonexistent', {}), /Unknown schema/);
});
