import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * The core stays generic: engine specifics live in `engine-profiles/<engine>/`, assistant specifics in
 * `assistants.js` and `assistants/`, knowledge in `knowledge/` and `recipes/`. Comments may name an engine as
 * an example; code literals and the prompts every migration loads may not.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const specific = /\b(?:godot|unity|unreal|gamemaker|game ?maker|igor|gdscript|uproject|tscn|yyp|codex|claude|cursor|copilot|windsurf|request_user_input|askuserquestion)\b/i;
const exceptions = new Map([
  ['tools/installer/lib/ide-config.js', 'documented upgrade shim for registrations written before c958b68']
]);
const withoutComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');

async function files(directory) {
  const entries = await readdir(join(root, directory), { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath ?? entry.path, entry.name)).split('\\').join('/'));
}

const owned = path => /^src\/gems\/(?:engine-profiles\/[^/]+\/|assistants\/|assistants\.js$|languages\.js$|modules\/migration\/(?:knowledge|recipes)\/)/.test(path);

test('keeps engine and assistant names out of the core code', async () => {
  const code = [...await files('src'), ...await files('tools/installer'), ...await files('tools/validator'), ...await files('bin')]
    .filter(path => path.endsWith('.js') && !owned(path) && !exceptions.has(path));
  assert.ok(code.length > 20);
  const findings = [];
  for (const path of code) {
    const text = withoutComments(await readFile(join(root, path), 'utf8'));
    for (const match of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*?)\1/g)) {
      if (specific.test(match[2])) findings.push(`${path}: ${match[0].slice(0, 80)}`);
    }
  }
  assert.deepEqual(findings, []);
});

test('keeps engine and assistant names out of the prompts every migration loads', async () => {
  const prompts = [...await files('src/gems/core'), ...await files('src/gems/modules/migration'), ...await files('src/gems/ide-configs')]
    .filter(path => /\.(?:ya?ml|md|json)$/.test(path) && !owned(path));
  assert.ok(prompts.length > 15);
  const findings = [];
  for (const path of prompts) {
    (await readFile(join(root, path), 'utf8')).split('\n').forEach((line, index) => {
      if (specific.test(line)) findings.push(`${path}:${index + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(findings, []);
});
