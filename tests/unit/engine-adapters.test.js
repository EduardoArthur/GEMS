import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectEngines, engineAdapter, engineAdapters, genericAdapter, projectSkip } from '../../src/gems/engine-adapters.js';
import { supportedEngines } from '../../src/gems/engine-profiles.js';
import { GitignoreGenerator } from '../../tools/installer/lib/gitignore-generator.js';

const hooks = ['detect', 'contentKind', 'references', 'staticChecks', 'afterCopy', 'register', 'eventScript'];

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
