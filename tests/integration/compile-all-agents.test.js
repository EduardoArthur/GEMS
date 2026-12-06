/**
 * Integration test: compile every real agent YAML in the repo and verify
 * the produced markdown is non-empty and contains the agent's name.
 *
 * Also runs the schema validator over every real agent — this is our
 * safety net against drift.
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname, basename } from 'path';
import { fileURLToPath } from 'url';
import { readFile } from 'fs/promises';
import yaml from 'js-yaml';

import { supportedEngines } from '../../src/gems/engine-profiles.js';
import { AgentCompiler } from '../../tools/installer/lib/agent-compiler.js';
import { SchemaValidator } from '../../tools/validator/validator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, '..', '..');
const SRC_ROOT = join(PROJECT_ROOT, 'src', 'gems');

async function findAgentFiles() {
  const { readdir } = await import('fs/promises');
  const results = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.agent.yaml')) results.push(full);
    }
  }
  await walk(SRC_ROOT);
  return results;
}

describe('All real agents', () => {
  let agentFiles;
  let validator;
  const compiler = new AgentCompiler();

  before(async () => {
    agentFiles = await findAgentFiles();
    validator = new SchemaValidator();
    await validator.load();
  });

  it('ships a definition and active command for each registered engine specialist', async () => {
    const { readdir } = await import('fs/promises');
    let engineAgentCount = 0;
    for (const { id: engine } of supportedEngines) {
      const adapted = join(SRC_ROOT, 'engine-profiles', engine);
      const fromYaml = async path => yaml.load(await readFile(path, 'utf8'));
      const { migration_specialists: specialists } = await fromYaml(join(adapted, 'engine-profile.yaml'));
      const names = specialists.map(({ id }) => `${id}.agent.yaml`).sort();
      assert.deepEqual(names, (await readdir(join(adapted, 'agents'))).sort());
      for (const { id, action } of specialists) {
        const agent = await fromYaml(join(adapted, 'agents', `${id}.agent.yaml`));
        assert.equal(agent.metadata.id, `_gems/migration/agents/${id}.md`);
        assert.ok(agent.menu.some(entry => entry.trigger === action && entry.action === `#${action}`));
        assert.ok(agent.actions[action].trim());
      }
      engineAgentCount += names.length;
    }
    assert.equal(agentFiles.length, 5 + engineAgentCount);
  });

  it('every agent file compiles to non-empty Markdown', async () => {
    for (const file of agentFiles) {
      const raw = await readFile(file, 'utf8');
      const data = yaml.load(raw);
      assert.ok(data, `YAML is empty: ${file}`);

      const md = compiler.generateMarkdown(data);
      assert.ok(md.length > 200, `Compiled MD too short for ${file}`);
      const name = data.metadata?.name;
      if (name) {
        assert.ok(
          md.includes(`# ${name}`),
          `Compiled MD for ${basename(file)} missing "# ${name}"`
        );
      }
    }
  });

  it('every agent passes the compiler.validate()', async () => {
    const failures = [];
    for (const file of agentFiles) {
      const raw = await readFile(file, 'utf8');
      const data = yaml.load(raw);
      const r = compiler.validate(data);
      if (!r.valid) failures.push({ file, errors: r.errors });
    }
    assert.equal(
      failures.length,
      0,
      `Agents failed compiler.validate():\n${failures
        .map((f) => `  ${f.file}: ${f.errors.join('; ')}`)
        .join('\n')}`
    );
  });

  it('every agent passes the JSON schema validator', async () => {
    const failures = [];
    for (const file of agentFiles) {
      const r = await validator.validateFile('agent', file);
      if (!r.valid) failures.push({ file, errors: r.errors });
    }
    // NOTE: If this fails, the schema or an agent has drifted. Fix one of them.
    assert.equal(
      failures.length,
      0,
      `Agents failed schema validation:\n${failures
        .slice(0, 10)
        .map((f) => `  ${f.file}: ${f.errors.join('; ')}`)
        .join('\n')}${failures.length > 10 ? `\n  ... and ${failures.length - 10} more` : ''}`
    );
  });
});

describe('All real module.yaml files', () => {
  it('pass the module schema', async () => {
    const validator = new SchemaValidator();
    await validator.load();
    const results = await validator.validateDirectory(
      'module',
      SRC_ROOT,
      /^module\.yaml$/
    );
    const failures = results.filter((r) => !r.valid);
    assert.equal(
      failures.length,
      0,
      `Module files failed validation:\n${failures
        .map((f) => `  ${f.file}: ${f.errors.join('; ')}`)
        .join('\n')}`
    );
  });
});

describe('All real workflow.yaml files', () => {
  it('pass the workflow schema', async () => {
    const validator = new SchemaValidator();
    await validator.load();
    const results = await validator.validateDirectory(
      'workflow',
      SRC_ROOT,
      /^workflow\.yaml$/
    );
    const failures = results.filter((r) => !r.valid);
    assert.deepEqual(failures, []);
  });
});
