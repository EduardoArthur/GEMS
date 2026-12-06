import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseLenientJson } from '../../src/gems/engine-profiles/gamemaker-2026/project-records.js';
import { staticChecks } from '../../src/gems/static-checks.js';
import { withSandbox } from '../helpers/sandbox.js';

async function project(root, files) {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
}

const rules = issues => issues.map(issue => `${issue.severity}:${issue.rule}:${issue.file}`).sort();

test('resolves Godot resource paths in scenes, scripts and project settings', async () => {
  await withSandbox(async ({ path }) => {
    await project(path, {
      'project.godot': 'config_version=5\n[application]\nrun/main_scene="res://scenes/start.tscn"\n[autoload]\nScore="*res://scripts/score.gd"\n',
      'scenes/main.tscn': '[gd_scene format=3]\n\n[ext_resource type="Texture2D" path="res://assets/hero.png" id="1"]\n[ext_resource type="Script" uid="uid://abc" path="res://scripts/hero.gd" id="2"]\n',
      'scripts/hero.gd': 'extends "res://scripts/base.gd"\nconst Food = preload("res://scenes/food.tscn")\n',
      'scripts/base.gd': 'extends Node2D\n'
    });
    const issues = await staticChecks('godot-4', path, ['project.godot', 'scenes/main.tscn', 'scripts/hero.gd', 'scripts/missing.gd']);
    assert.deepEqual(rules(issues), [
      'error:godot-autoload:project.godot',
      'error:godot-ext-resource:scenes/main.tscn',
      'error:godot-main-scene:project.godot',
      'error:godot-script-load:scripts/hero.gd'
    ].sort());
    assert.equal(issues.find(issue => issue.rule === 'godot-ext-resource').line, 3);
    await project(path, { 'scenes/start.tscn': '[gd_scene format=3]\n', 'assets/hero.png': 'png', 'scenes/food.tscn': '[gd_scene format=3]\n', 'scripts/score.gd': 'extends Node\n' });
    assert.deepEqual(await staticChecks('godot-4', path, ['project.godot', 'scenes/main.tscn', 'scripts/hero.gd']), []);
  }, 'gems-static-godot');
});

test('parses GameMaker records with trailing commas and checks registration', async () => {
  assert.deepEqual(parseLenientJson('{"a":[1,2,],"b":{"c":3,},}'), { a: [1, 2], b: { c: 3 } });
  await withSandbox(async ({ path }) => {
    await project(path, {
      'Game.yyp': '{"resources":[\n{"id":{"name":"spr_a","path":"sprites/spr_a/spr_a.yy",},},\n{"id":{"name":"obj_b","path":"objects/obj_b/obj_b.yy",},},\n],}',
      'sprites/spr_a/spr_a.yy': '{"name":"spr_a",}',
      'rooms/rm_c/rm_c.yy': '{"name":"rm_c","layers":[{"instances":[{"objectId":{"name":"obj_b","path":"objects/obj_b/obj_b.yy",},},],},],}',
      'scripts/scr_d/scr_d.yy': '{"name": "scr_d" "broken": true}'
    });
    const issues = await staticChecks('gamemaker-2026', path, ['Game.yyp', 'rooms/rm_c/rm_c.yy', 'scripts/scr_d/scr_d.yy']);
    assert.deepEqual(rules(issues), [
      'error:gamemaker-parse:scripts/scr_d/scr_d.yy',
      'error:gamemaker-registration:rooms/rm_c/rm_c.yy',
      'error:gamemaker-registration:scripts/scr_d/scr_d.yy',
      'error:gamemaker-resource-path:Game.yyp',
      'error:gamemaker-resource-path:rooms/rm_c/rm_c.yy'
    ].sort());
  }, 'gems-static-gamemaker');
});

test('finds Unity assets without .meta, duplicated GUIDs and unresolved references', async () => {
  await withSandbox(async ({ path }) => {
    const guid = 'a'.repeat(32);
    await project(path, {
      'Assets/Hero.png': 'png',
      'Assets/Food.png': 'png',
      'Assets/Food.png.meta': `fileFormatVersion: 2\nguid: ${guid}\n`,
      'Assets/Copy.png.meta': `fileFormatVersion: 2\nguid: ${guid}\n`,
      'Assets/Copy.png': 'png',
      'Assets/Level.prefab': `m_Sprite: {fileID: 21300000, guid: ${'b'.repeat(32)}, type: 3}\nm_Shader: {fileID: 46, guid: 0000000000000000f000000000000000, type: 0}\n`,
      'Assets/Level.prefab.meta': `guid: ${'c'.repeat(32)}\n`
    });
    const issues = await staticChecks('unity-6', path, ['Assets/Hero.png', 'Assets/Level.prefab']);
    assert.deepEqual(rules(issues), [
      'error:unity-duplicate-guid:Assets/Food.png.meta',
      'error:unity-meta:Assets/Hero.png',
      'warning:unity-guid:Assets/Level.prefab'
    ].sort());
  }, 'gems-static-unity');
});

test('checks Unreal modules and generated header includes', async () => {
  await withSandbox(async ({ path }) => {
    await project(path, {
      'Game.uproject': JSON.stringify({ Modules: [{ Name: 'Game' }, { Name: 'Tools' }] }),
      'Source/Game/Game.Build.cs': 'using UnrealBuildTool;\n',
      'Source/Game/Snake.h': '#pragma once\n#include "CoreMinimal.h"\nUCLASS()\nclass ASnake : public AActor {};\n',
      'Source/Game/Food.h': '#pragma once\n#include "Food.generated.h"\n#include "CoreMinimal.h"\nUCLASS()\nclass AFood : public AActor {};\n',
      'Source/Game/Ok.h': '#pragma once\n#include "CoreMinimal.h"\n#include "Ok.generated.h"\nUSTRUCT()\nstruct FOk {};\n',
      'Config/bad.json': '{"a": }'
    });
    const issues = await staticChecks('unreal-5', path, ['Game.uproject', 'Source/Game/Snake.h', 'Source/Game/Food.h', 'Source/Game/Ok.h', 'Config/bad.json']);
    assert.deepEqual(rules(issues), [
      'error:json:Config/bad.json',
      'error:unreal-generated-include:Source/Game/Food.h',
      'error:unreal-generated-include:Source/Game/Snake.h',
      'error:unreal-module:Game.uproject'
    ].sort());
  }, 'gems-static-unreal');
});
