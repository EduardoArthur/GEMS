import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { AgentCompiler } from '../../tools/installer/lib/agent-compiler.js';

const root = fileURLToPath(new URL('../../src/ge-ms/', import.meta.url));

async function agents() {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.agent.yaml'))
    .map(entry => join(entry.parentPath ?? entry.path, entry.name));
  return Promise.all(files.map(async file => ({ file, agent: yaml.load(await readFile(file, 'utf8')) })));
}

test('core roles and implementation leads are procedures traced to the migration model', async () => {
  const all = await agents();
  const procedures = all.filter(({ agent }) => agent.capabilities);
  const ids = procedures.map(({ agent }) => agent.metadata.id.split('/').at(-1)).sort();
  assert.deepEqual(ids, [
    'engine-specialist.md', 'equivalence-verifier.md', 'gamemaker-gml-lead.md', 'ge-ms-orchestrator.md', 'godot-gdscript-lead.md',
    'migration-planner.md', 'source-analyst.md', 'ue5-programmer-lead.md', 'unity-csharp-lead.md'
  ]);
  for (const { file, agent } of procedures) {
    const defined = new Set(Object.keys(agent.capabilities));
    assert.ok(agent.model, `${file} declares its role in the model`);
    for (const capability of agent.model.capabilities) assert.ok(defined.has(capability), `${file}: model capability ${capability} has a procedure`);
    for (const item of agent.menu.filter(entry => entry.capability)) {
      assert.ok(defined.has(item.capability), `${file}: *${item.trigger} points to a defined capability`);
    }
  }
});

test('compiles a procedure with its steps, definition of done and rejection criteria', async () => {
  const { agent } = (await agents()).find(({ agent }) => agent.metadata.id.endsWith('godot-gdscript-lead.md'));
  const markdown = new AgentCompiler().generateMarkdown(agent);
  assert.match(markdown, /## Role in the Migration Model\n\n- \*\*Agent type\*\* · Especialista de Destino/);
  assert.match(markdown, /### `\*implement`\n\n[^\n]+\n\n#### Capability `port-unit`/);
  assert.match(markdown, /\*\*Steps\*\*\n\n1\. Run `ge-ms attempt start/);
  assert.match(markdown, /\*\*Done when\*\*\n\n- \[ \] `ge-ms attempt finish` accepted the unit\./);
  assert.match(markdown, /\*\*Reject the result if\*\*\n\n- Media drawn, generated or downloaded/);
  assert.match(markdown, /## Capabilities\n\n### Capability `deliver-candidate`/);
  assert.match(markdown, /Do not read:\n\n- Raw logs/);
});
