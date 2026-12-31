import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { engineAdapter } from '../../src/ge-ms/engine-adapters.js';
import { exportPresetNames } from '../../src/ge-ms/engine-profiles/godot-4/export-presets.js';
import { withSandbox } from '../helpers/sandbox.js';

const godot = engineAdapter('godot-4');
const setup = { platform: 'Windows desktop', target_version: '4.3' };
const environment = (...names) => ({
  tools: [{ id: 'engine', command: ['godot'], version_args: ['--version'] }],
  checks: names.map((name, index) => ({ id: `export-${index}`, kind: index ? 'build' : 'preflight', command: ['godot', '--headless', '--path', '.', '--export-release', name, 'build/game.exe'] }))
});
const presets = text => [...text.matchAll(/^\[preset\.(\d+)\]\n\nname="([^"]*)"\nplatform="([^"]*)"\nrunnable=(\w+)/gm)].map(match => match.slice(1).join(' | '));

test('reads the preset names of every export flag in the environment record', () => {
  assert.deepEqual(exportPresetNames({
    tools: [{ id: 'engine', command: ['godot', '--version'] }],
    checks: [
      { id: 'a', kind: 'preflight', command: ['godot', '--headless', '--export-release', 'Windows Desktop', 'build/a.exe'] },
      { id: 'b', kind: 'build', command: ['godot', '--export-debug', 'Windows Desktop', 'build/b.exe'] },
      { id: 'c', kind: 'build', command: ['godot', '--export-pack', 'Web', 'build/c.pck'] },
      { id: 'd', kind: 'test', command: ['godot', '--headless', '--script', 'tests/run.gd'] }
    ]
  }), ['Windows Desktop', 'Web']);
});

test('writes the export presets a new Godot project lacks, for the setup platform and version', async () => {
  await withSandbox(async ({ path }) => {
    const file = join(path, 'export_presets.cfg');
    const result = await godot.prepareEnvironment({ projectRoot: path, environment: environment('Windows Desktop', 'release'), setup });
    assert.deepEqual(result.files, ['export_presets.cfg']);
    assert.deepEqual(result.summary, [
      'Added the export preset "Windows Desktop" for Windows Desktop to export_presets.cfg.',
      'Added the export preset "release" for Windows Desktop to export_presets.cfg.'
    ]);
    const written = await readFile(file, 'utf8');
    // Godot runs one preset per platform from the editor; the second one for the same platform is not runnable.
    assert.deepEqual(presets(written), ['0 | Windows Desktop | Windows Desktop | true', '1 | release | Windows Desktop | false']);
    assert.match(written, /\[preset\.0\.options\]\n\ncustom_template\/debug=""\ncustom_template\/release=""\n/);

    // Nothing changes once every named preset exists.
    assert.deepEqual(await godot.prepareEnvironment({ projectRoot: path, environment: environment('Windows Desktop', 'release'), setup }), { files: [], summary: [] });
    assert.equal(await readFile(file, 'utf8'), written);
  }, 'ge-ms-godot-presets');
});

test('keeps the presets a developer made and adds only the missing one after them', async () => {
  await withSandbox(async ({ path }) => {
    const file = join(path, 'export_presets.cfg');
    const own = '[preset.0]\r\n\r\nname="Mine"\r\nplatform="Windows Desktop"\r\nrunnable=true\r\nexport_path="out/mine.exe"\r\n\r\n[preset.0.options]\r\n\r\napplication/icon="res://icon.svg"\r\n';
    await writeFile(file, own);
    await godot.prepareEnvironment({ projectRoot: path, environment: environment('Mine', 'Linux'), setup });
    const written = await readFile(file, 'utf8');
    assert.ok(written.startsWith(own.trimEnd()), 'the developer\'s preset is kept byte for byte');
    assert.ok(!/[^\r]\n/.test(written), 'the added preset follows the file\'s line endings');
    assert.deepEqual(presets(written.replace(/\r\n/g, '\n')), ['0 | Mine | Windows Desktop | true', '1 | Linux | Linux | true']);
  }, 'ge-ms-godot-own-presets');
});

test('names the export platform for the Godot version and refuses a platform it cannot tell', async () => {
  await withSandbox(async ({ path }) => {
    await godot.prepareEnvironment({ projectRoot: path, environment: environment('Linux', 'game'), setup: { platform: 'Ubuntu Linux', target_version: '4.2.2' } });
    assert.deepEqual(presets(await readFile(join(path, 'export_presets.cfg'), 'utf8')), ['0 | Linux | Linux/X11 | true', '1 | game | Linux/X11 | false']);
    await assert.rejects(
      godot.prepareEnvironment({ projectRoot: path, environment: environment('console-build'), setup: { platform: 'Nintendo Switch', target_version: '4.3' } }),
      /Cannot tell the Godot export platform of the preset "console-build" from the setup platform "Nintendo Switch"\. Name the preset after the platform/
    );
  }, 'ge-ms-godot-platforms');
});
