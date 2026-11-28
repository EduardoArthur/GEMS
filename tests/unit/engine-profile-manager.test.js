import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

import { EngineProfileManager } from '../../src/gems/engine-profiles.js';

describe('EngineProfileManager', () => {
  let epm;

  before(() => {
    epm = new EngineProfileManager();
  });

  describe('load()', () => {
    it('loads the unreal-5 engine profile', async () => {
      const profile = await epm.load('unreal-5');
      assert.equal(profile.schema_version, '1.0');
      assert.equal(profile.engine.id, 'unreal-5');
      assert.equal(profile.engine.name, 'Unreal Engine 5');
      assert.ok(profile.paradigms.primary_languages.includes('cpp'));
      assert.ok(profile.paradigms.primary_languages.includes('blueprint'));
    });

    it('caches repeated loads of the same engine', async () => {
      const a = await epm.load('unreal-5');
      const b = await epm.load('unreal-5');
      assert.strictEqual(a, b, 'Should return cached instance');
    });

    it('throws a clear error for unknown engine ids', async () => {
      const fresh = new EngineProfileManager();
      await assert.rejects(() => fresh.load('nope-9999'), /not found/);
    });

    it('loads the godot-4 profile', async () => {
      const fresh = new EngineProfileManager();
      const profile = await fresh.load('godot-4');
      assert.equal(profile.engine.id, 'godot-4');
      assert.equal(profile.engine.name, 'Godot 4');
      assert.ok(profile.paradigms.primary_languages.includes('gdscript'));
    });

    it('loads the unity-6 profile', async () => {
      const fresh = new EngineProfileManager();
      const profile = await fresh.load('unity-6');
      assert.equal(profile.engine.id, 'unity-6');
      assert.equal(profile.engine.name, 'Unity 6');
      assert.ok(profile.paradigms.primary_languages.includes('csharp'));
    });
  });
});
