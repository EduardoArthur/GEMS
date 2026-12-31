import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadEngineProfile, supportedEngines } from '../../src/ge-ms/engine-profiles.js';

test('loads the valid profile of every supported engine', async () => {
  for (const { id, name } of supportedEngines) {
    const { engine } = await loadEngineProfile(id);
    assert.deepEqual([engine.id, engine.name], [id, name]);
  }
  await assert.rejects(loadEngineProfile('nope-9999'), /ENOENT/);
});
