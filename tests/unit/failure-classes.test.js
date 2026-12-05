import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { locateExecutable, resolveCheck } from '../../src/gems/environment.js';
import { classifyFailure, outputLines } from '../../src/gems/failure-classes.js';
import { spawnPlan } from '../../src/gems/technical-checks.js';
import { withSandbox } from '../helpers/sandbox.js';

const log = lines => [JSON.stringify({ id: 'run', command: ['x'] }), ...lines, JSON.stringify({ exit_code: 1 })].join('\n');

test('classifies launch errors as environment failures with a stable signature', () => {
  const missing = classifyFailure({ error_code: 'ENOENT', error: 'spawn godot ENOENT' }, '', 'C:/Tools/godot.exe');
  assert.equal(missing.failure_class, 'environment');
  assert.match(missing.summary[0], /Could not launch C:\/Tools\/godot\.exe \(ENOENT\)/);
  const again = classifyFailure({ error_code: 'ENOENT', error: 'spawn godot ENOENT' }, '', 'D:/Other/godot.exe');
  assert.equal(again.signature, missing.signature);
  assert.match(classifyFailure({ error_code: 'EINVAL' }, '', 'RunUAT.bat').summary[0], /interpreter or a \.cmd\/\.bat/);
});

test('classifies engine output by the first known signature', () => {
  const cases = [
    ['ERROR: No export template found at the expected path: C:/Users/x/AppData/Roaming/Godot/export_templates/4.3.stable/windows_release_x86_64.exe', 'environment'],
    ['Android SDK not found. Configure it in the preferences.', 'environment'],
    ['ERROR: Failed loading resource: res://assets/hero.png.', 'import'],
    ['SCRIPT ERROR: Parse Error: Identifier "speed" not declared in the current scope.', 'compile'],
    ['Assets/Scripts/Snake.cs(12,5): error CS0103: The name \'dir\' does not exist in the current context', 'compile'],
    ['AssertionError: expected 3 cells but got 2', 'test']
  ];
  for (const [line, expected] of cases) {
    const result = classifyFailure({ exit_code: 1 }, log(['Godot Engine v4.3.stable', line]));
    assert.equal(result.failure_class, expected, line);
    assert.equal(result.summary[0], line);
  }
});

test('routes Unity and Unreal machine problems as environment failures', () => {
  const cases = [
    ['No valid Unity Editor license found. Please activate your license.', 'environment'],
    ['Multiple Unity instances cannot open the same project.', 'environment'],
    ['Error building player because build target was unsupported', 'environment'],
    ['Unable to find valid installation of Visual Studio', 'environment'],
    ['Engine modules are out of date, and cannot be compiled while the engine is running. Please build through your IDE.', 'environment'],
    ['The following modules are missing or built with a different engine version:', 'environment'],
    ['Broken text PPtr in file(Assets/Scenes/Main.unity). Local file identifier (1234) doesn\'t exist!', 'import'],
    ['The referenced script on this Behaviour (Game Object \'Snake\') is missing!', 'import'],
    ['LogUObjectGlobals: Warning: Failed to load \'/Game/Art/Head\': Can\'t find file.', 'import'],
    ['Error: Couldn\'t find parent type for \'ASnake\' named \'APawnn\' in current module', 'compile'],
    ['Snake.cpp.obj : error LNK2019: unresolved external symbol', 'compile']
  ];
  for (const [line, expected] of cases) assert.equal(classifyFailure({ exit_code: 1 }, log([line])).failure_class, expected, line);
});

test('ignores digits and paths in signatures and summarizes unknown failures by their tail', () => {
  const first = classifyFailure({ exit_code: 1 }, log(['SCRIPT ERROR: Parse Error at line 12 in C:/game/a.gd']));
  const second = classifyFailure({ exit_code: 1 }, log(['SCRIPT ERROR: Parse Error at line 48 in D:/other/b.gd']));
  assert.equal(first.signature, second.signature);
  const unknown = classifyFailure({ exit_code: 3 }, log(['starting', 'something odd happened']));
  assert.equal(unknown.failure_class, 'unknown');
  assert.deepEqual(unknown.summary, ['starting', 'something odd happened']);
  assert.deepEqual(outputLines(log(['a', ''])), ['a']);
});

test('runs Windows scripts through the shell and everything else directly', () => {
  const direct = spawnPlan(['C:/Tools/godot.exe', '--headless']);
  assert.deepEqual(direct, { file: 'C:/Tools/godot.exe', args: ['--headless'], shell: false });
  const script = spawnPlan(['C:/Program Files/Epic/RunUAT.bat', 'BuildCookRun', '-project=C:/My Game/Game.uproject']);
  if (process.platform === 'win32') {
    assert.equal(script.shell, true);
    assert.equal(script.file, '"C:/Program Files/Epic/RunUAT.bat" BuildCookRun "-project=C:/My Game/Game.uproject"');
  } else {
    assert.equal(script.shell, false);
  }
});

test('resolves plan checks from the environment record and locates executables', async () => {
  const environment = { checks: [{ id: 'release', kind: 'build', command: ['engine', '--export'] }] };
  assert.deepEqual(resolveCheck(environment, { id: 'build', kind: 'build', uses: 'release' }), ['engine', '--export']);
  assert.deepEqual(resolveCheck(null, { id: 'build', kind: 'build', command: ['legacy'] }), ['legacy']);
  assert.throws(() => resolveCheck(environment, { id: 'b', kind: 'build', uses: 'other' }), /Environment check other is missing/);
  assert.throws(() => resolveCheck(environment, { id: 't', kind: 'test', uses: 'release' }), /is a build check/);
  await withSandbox(async ({ path }) => {
    await mkdir(join(path, 'bin'));
    await writeFile(join(path, 'bin', 'tool.cmd'), '@echo off\n');
    assert.equal(await locateExecutable('bin/tool.cmd', path), join(path, 'bin', 'tool.cmd'));
    assert.equal(await locateExecutable('missing-tool', path, { PATH: join(path, 'bin') }), null);
    const found = await locateExecutable('tool', path, { PATH: join(path, 'bin'), PATHEXT: '.CMD' });
    assert.equal(found, process.platform === 'win32' ? join(path, 'bin', 'tool.CMD') : null);
  }, 'gems-locate');
});
