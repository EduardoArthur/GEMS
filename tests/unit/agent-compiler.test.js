import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentCompiler } from '../../tools/installer/lib/agent-compiler.js';
import { withSandbox } from '../helpers/sandbox.js';

const compiler = new AgentCompiler();

test('renders the persona, commands, workflows and critical actions of an agent', () => {
  const markdown = compiler.generateMarkdown({
    metadata: { name: 'Example', title: 'Example Agent', icon: '🎯', module: 'migration' },
    persona: { role: 'Example Role', identity: 'I am an example agent.', communication_style: 'Friendly', principles: ['Be clear', 'Be helpful'] },
    critical_actions: ['Read docs first'],
    menu: [
      { trigger: 'hello', description: 'Say hello', workflow: '{module}/hello/workflow.yaml' },
      { trigger: 'bye', description: 'Say bye', action: '#farewell' }
    ],
    actions: { farewell: 'Say goodbye politely.\n' }
  });
  assert.match(markdown, /^# Example\n\n> Example Agent 🎯\n/);
  assert.match(markdown, /<role>Example Role<\/role>\n<identity>\nI am an example agent\.\n<\/identity>/);
  assert.match(markdown, /<communication_style>\nFriendly\n/);
  assert.match(markdown, /<principles>\n- Be clear\n- Be helpful\n<\/principles>/);
  assert.match(markdown, /<critical_actions>\nExecute these actions before responding:\n\n- Read docs first\n/);
  assert.match(markdown, /\| `\*hello` \| Say hello \|\n\| `\*bye` \| Say bye \|\n\| `\*help` .*\n\| `\*chat` /);
  assert.match(markdown, /<workflows>\n- `\*hello` → `\{module\}\/hello\/workflow\.yaml`\n<\/workflows>/);
  assert.match(markdown, /## Command Instructions\n\n### `\*bye`\n\nSay goodbye politely\.\n\n---/);
});

test('omits the sections an agent does not declare and compiles a file on disk', async () => {
  await withSandbox(async ({ path }) => {
    const source = join(path, 'mini.agent.yaml');
    await writeFile(source, 'metadata: { name: Mini, title: Minimal, icon: "🤏", module: core }\npersona: { role: Minimal Role, identity: Tiny agent. }\nmenu: [{ trigger: go, description: Just go }]\n');
    await compiler.compile(source, join(path, 'mini.md'));
    const markdown = await readFile(join(path, 'mini.md'), 'utf8');
    for (const section of ['# Mini', '## Persona', '## Commands', '`*go`']) assert.ok(markdown.includes(section), section);
    for (const section of ['## Critical Actions', '<principles>', '## Specialist Routes', '## Context', '## Command Instructions', '## Capabilities']) {
      assert.ok(!markdown.includes(section), section);
    }
  }, 'ge-ms-agent-compiler');
});
