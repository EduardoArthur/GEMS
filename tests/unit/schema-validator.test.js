import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

import { SchemaValidator } from '../../tools/validator/validator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FIXTURES = join(__dirname, '..', 'fixtures');
const PROJECT_ROOT = join(__dirname, '..', '..');

describe('SchemaValidator', () => {
  let validator;

  before(async () => {
    validator = new SchemaValidator();
    await validator.load();
  });

  describe('agent schema', () => {
    it('accepts a well-formed agent fixture', async () => {
      const result = await validator.validateFile('agent', join(FIXTURES, 'valid-agent.yaml'));
      assert.equal(
        result.valid,
        true,
        `Expected valid agent to pass. Errors:\n${result.errors.join('\n')}`
      );
    });

    it('rejects the broken agent fixture', async () => {
      const result = await validator.validateFile('agent', join(FIXTURES, 'invalid-agent.yaml'));
      assert.equal(result.valid, false);
      assert.ok(result.errors.length > 0, 'Expected at least one error');
    });

    it('rejects an empty object', () => {
      const result = validator.validate('agent', {});
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes('metadata') || e.includes('required')));
    });

    it('rejects an agent id that does not match the pattern', () => {
      const result = validator.validate('agent', {
        metadata: {
          id: 'totally/wrong.txt',
          name: 'X',
          title: 'X Agent',
          icon: '🤖',
          module: 'migration'
        },
        persona: {
          role: 'Role',
          identity: 'x'.repeat(60)
        },
        menu: [{ trigger: 'ok', description: 'do something' }]
      });
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes('pattern') || e.includes('id')));
    });

    it('rejects a menu trigger starting with asterisk', () => {
      const result = validator.validate('agent', {
        metadata: {
          id: '_gems/migration/agents/x.md',
          name: 'XX',
          title: 'X Agent',
          icon: '🤖',
          module: 'migration'
        },
        persona: { role: 'Role', identity: 'x'.repeat(60) },
        menu: [{ trigger: '*ping', description: 'with asterisk is wrong' }]
      });
      assert.equal(result.valid, false);
    });
  });

  describe('workflow schema', () => {
    it('accepts the valid workflow fixture', async () => {
      const result = await validator.validateFile('workflow', join(FIXTURES, 'valid-workflow.yaml'));
      assert.equal(
        result.valid,
        true,
        `Expected valid workflow to pass. Errors:\n${result.errors.join('\n')}`
      );
    });

    it('rejects the invalid workflow fixture', async () => {
      const result = await validator.validateFile('workflow', join(FIXTURES, 'invalid-workflow.yaml'));
      assert.equal(result.valid, false);
      assert.ok(result.errors.length >= 2, `Expected multiple errors, got: ${result.errors.join('; ')}`);
    });
  });

  describe('module schema', () => {
    it('validates existing real module.yaml files', async () => {
      const modulesDir = join(PROJECT_ROOT, 'src', 'gems');
      const results = await validator.validateDirectory('module', modulesDir, /^module\.yaml$/);
      assert.equal(results.length, 2);
      const failures = results.filter((r) => !r.valid);
      assert.equal(
        failures.length,
        0,
        `Real module files should validate. Failures:\n${failures
          .map((f) => `${f.file}: ${f.errors.join('; ')}`)
          .join('\n')}`
      );
    });
  });

  describe('reliability', () => {
    it('throws if validate() is called before load()', () => {
      const fresh = new SchemaValidator();
      assert.throws(() => fresh.validate('agent', {}), /not loaded/i);
    });

    it('throws for unknown schema name', () => {
      assert.throws(() => validator.validate('nonexistent', {}), /Unknown schema/);
    });
  });
});
