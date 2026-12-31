import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { supportedEngines } from '../../src/ge-ms/engine-profiles.js';
import { AgentCompiler } from '../../tools/installer/lib/agent-compiler.js';
import { getValidator } from '../../tools/validator/validator.js';

const root = fileURLToPath(new URL('../../src/ge-ms/', import.meta.url));
const load = async path => yaml.load(await readFile(path, 'utf8'));
const coreAgents = 5;
let agents;
before(async () => {
  agents = await (await getValidator()).validateDirectory('agent', root, /\.agent\.yaml$/);
});

test('ships a definition and active command for each registered engine specialist', async () => {
  let specialistCount = 0;
  for (const { id: engine } of supportedEngines) {
    const folder = join(root, 'engine-profiles', engine);
    const { migration_specialists: specialists } = await load(join(folder, 'engine-profile.yaml'));
    assert.deepEqual(specialists.map(({ id }) => `${id}.agent.yaml`).sort(), (await readdir(join(folder, 'agents'))).sort());
    for (const { id, action } of specialists) {
      const agent = await load(join(folder, 'agents', `${id}.agent.yaml`));
      assert.equal(agent.metadata.id, `_ge-ms/migration/agents/${id}.md`);
      assert.ok(agent.menu.some(entry => entry.trigger === action && entry.action === `#${action}`));
      assert.ok(agent.actions[action].trim());
    }
    specialistCount += specialists.length;
  }
  assert.equal(agents.length, coreAgents + specialistCount);
});

test('every shipped agent and workflow matches its schema, and every agent compiles', async () => {
  const workflows = await (await getValidator()).validateDirectory('workflow', root, /^workflow\.yaml$/);
  assert.equal(workflows.length, 4);
  assert.deepEqual([...agents, ...workflows].filter(result => !result.valid), []);
  for (const { file } of agents) {
    const agent = await load(file);
    assert.ok(new AgentCompiler().generateMarkdown(agent).startsWith(`# ${agent.metadata.name}\n`), file);
  }
});
