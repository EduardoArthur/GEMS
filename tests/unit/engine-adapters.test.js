import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { detectEngines, engineAdapter, engineAdapters, genericAdapter, projectSkip } from '../../src/gems/engine-adapters.js';
import { supportedEngines } from '../../src/gems/engine-profiles.js';
import { GitignoreGenerator } from '../../tools/installer/lib/gitignore-generator.js';

const hooks = ['detect', 'contentKind', 'references', 'staticChecks', 'afterCopy', 'register', 'eventScript', 'prepareEnvironment'];

test('gives every supported engine an adapter in its own folder and a generic one to anything else', () => {
  assert.deepEqual(engineAdapters.map(adapter => adapter.id).sort(), supportedEngines.map(engine => engine.id).sort());
  for (const adapter of engineAdapters) {
    assert.equal(engineAdapter(adapter.id), adapter);
    for (const hook of hooks.filter(name => name in adapter)) assert.equal(typeof adapter[hook], 'function', `${adapter.id}.${hook}`);
    assert.ok(Array.isArray(adapter.generatedFolders) && Array.isArray(adapter.gitignore), adapter.id);
  }
  assert.equal(engineAdapter('cocos-3'), genericAdapter);
  assert.equal(engineAdapter(undefined), genericAdapter);
  // Only engines that keep a project registry register resources; only binary formats lack a reference graph.
  assert.deepEqual(engineAdapters.filter(adapter => adapter.register).map(adapter => adapter.id), ['gamemaker-2026']);
  assert.deepEqual(engineAdapters.filter(adapter => !adapter.references).map(adapter => adapter.id), ['unreal-5']);
  for (const folder of ['.git', '_gems', '.godot', '.import', 'Library', 'Temp', 'Logs', 'obj', 'Intermediate', 'Saved', 'DerivedDataCache', 'Binaries']) {
    assert.ok(projectSkip.has(folder), folder);
  }
});

test('detects the destination engine from the markers each adapter knows', async () => {
  const exists = path => Promise.resolve(path === 'ProjectSettings/ProjectVersion.txt');
  assert.deepEqual(await detectEngines({ rootFiles: ['project.godot'], exists: () => Promise.resolve(false) }), ['godot-4']);
  assert.deepEqual(await detectEngines({ rootFiles: ['snake.yyp'], exists: () => Promise.resolve(false) }), ['gamemaker-2026']);
  assert.deepEqual(await detectEngines({ rootFiles: ['game.uproject'], exists: () => Promise.resolve(false) }), ['unreal-5']);
  assert.deepEqual(await detectEngines({ rootFiles: [], exists }), ['unity-6']);
  assert.deepEqual(await detectEngines({ rootFiles: ['readme.md'], exists: () => Promise.resolve(false) }), []);
});

test('builds the .gitignore from the adapter patterns', () => {
  const godot = GitignoreGenerator.generate(engineAdapter('godot-4').gitignore, { outputFolder: 'out' });
  assert.match(godot, /^# Keep .*out\/ under version control\.$/m);
  assert.match(godot, /^\.godot\/$/m);
  assert.doesNotMatch(godot, /DerivedDataCache/);
  assert.match(GitignoreGenerator.generate(genericAdapter.gitignore), /engine-agnostic project/);
});

const gems = fileURLToPath(new URL('../../src/gems/', import.meta.url));
const migration = join(gems, 'modules', 'migration');

async function filesUnder(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath ?? entry.path, entry.name));
}

test('gives every supported engine a knowledge pack, and every cited knowledge or recipe file exists', async () => {
  for (const { id } of supportedEngines) {
    for (const name of ['project-format.md', 'import-and-assets.md', 'error-catalog.md']) {
      assert.ok(await stat(join(migration, 'knowledge', id, name)).catch(() => null), `knowledge/${id}/${name}`);
    }
  }
  const sources = (await filesUnder(gems)).filter(file => /\.(?:agent\.yaml|md)$/.test(file));
  const cited = new Map();
  for (const file of sources) {
    for (const match of (await readFile(file, 'utf8')).matchAll(/_gems\/migration\/((?:knowledge|recipes)\/[A-Za-z0-9._/-]+\.md)/g)) {
      cited.set(match[1], relative(gems, file));
    }
  }
  assert.ok(cited.size > 10);
  for (const [path, citedBy] of cited) {
    assert.ok(await stat(join(migration, path)).catch(() => null), `${path}, cited by ${citedBy}`);
  }
});

test('gives every ordered pair of supported engines a route recipe that loads both engines\' knowledge', async () => {
  const recipes = new Set(await readdir(join(migration, 'recipes')));
  const missing = [];
  for (const { id: source } of supportedEngines) {
    for (const { id: target } of supportedEngines.filter(engine => engine.id !== source)) {
      const name = `${source}-to-${target}.md`;
      if (!recipes.has(name)) {
        missing.push(name);
        continue;
      }
      const text = await readFile(join(migration, 'recipes', name), 'utf8');
      assert.ok(text.includes(`\`knowledge/${source}/project-format.md\``), `${name} loads the source project format`);
      assert.ok(text.includes(`\`knowledge/${target}/\``), `${name} points to the destination knowledge`);
    }
  }
  assert.deepEqual(missing, []);
  assert.equal(recipes.size, supportedEngines.length * (supportedEngines.length - 1));
});
