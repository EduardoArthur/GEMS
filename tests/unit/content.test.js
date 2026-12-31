import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { contentReport, scanSource, transferContent } from '../../src/ge-ms/content/content.js';
import { withSandbox, writeFiles } from '../helpers/sandbox.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const artifactsAt = root => ({
  projectRoot: root, outputRoot: join(root, '_ge-ms-output'),
  destinationPath: name => join(root, name)
});

test('inventories GameMaker sprites, rooms and sounds with their references', async () => {
  await withSandbox(async ({ path }) => {
    await writeFiles(path, {
      'Game.yyp': '{"resources":[{"id":{"name":"spr_run","path":"sprites/spr_run/spr_run.yy",},},{"id":{"name":"rm_one","path":"rooms/rm_one/rm_one.yy",},},],}',
      'sprites/spr_run/spr_run.yy': '{"frames":[{"name":"a",},{"name":"b",},],}',
      'sprites/spr_run/a.png': 'frame a',
      'sprites/spr_run/b.png': 'frame b',
      'rooms/rm_one/rm_one.yy': '{"layers":[],}',
      'sounds/snd_hit/snd_hit.wav': 'wav',
      'objects/obj_p/Step_0.gml': 'x += 1;',
      '.git/HEAD': 'ignored'
    });
    const inventory = await scanSource(path, 'gamemaker-2026');
    const byPath = Object.fromEntries(inventory.authored_content.map(item => [item.path, item]));
    assert.deepEqual(Object.keys(byPath).sort(), [
      'rooms/rm_one/rm_one.yy', 'sounds/snd_hit/snd_hit.wav', 'sprites/spr_run/a.png', 'sprites/spr_run/b.png', 'sprites/spr_run/spr_run.yy'
    ]);
    assert.equal(byPath['sprites/spr_run/spr_run.yy'].kind, 'animation');
    assert.equal(byPath['rooms/rm_one/rm_one.yy'].kind, 'map');
    assert.equal(byPath['sprites/spr_run/a.png'].id, 'sprites-spr-run-a-png');
    assert.deepEqual(byPath['sprites/spr_run/a.png'].referenced_by, ['sprites/spr_run/spr_run.yy']);
    assert.equal(byPath['sounds/snd_hit/snd_hit.wav'].used, false);
    assert.equal(inventory.files['objects/obj_p/Step_0.gml'], sha('x += 1;'));
    assert.equal(inventory.files['.git/HEAD'], undefined);
    assert.deepEqual(inventory.scripts, ['objects/obj_p/Step_0.gml']);
    assert.equal((await scanSource(path, 'gamemaker-2026')).source_revision, inventory.source_revision);
  }, 'ge-ms-scan-gm');
});

test('classifies Godot tile maps and sprite frames and follows res:// references', async () => {
  await withSandbox(async ({ path }) => {
    await writeFiles(path, {
      'levels/one.tscn': '[gd_scene format=3]\n[ext_resource type="Texture2D" path="res://art/tiles.png" id="1"]\n[node name="Map" type="TileMapLayer"]\n',
      'player.tscn': '[gd_scene format=3]\n[ext_resource type="SpriteFrames" path="res://anim/run.tres" id="1"]\n',
      'anim/run.tres': '[gd_resource type="SpriteFrames" format=3]\n',
      'art/tiles.png': 'tiles'
    });
    const kinds = Object.fromEntries((await scanSource(path, 'godot-4')).authored_content.map(item => [item.path, [item.kind, item.used]]));
    assert.deepEqual(kinds, { 'anim/run.tres': ['animation', true], 'art/tiles.png': ['asset', true], 'levels/one.tscn': ['map', false] });
  }, 'ge-ms-scan-godot');
});

test('reports new media and unused originals in a Godot destination', async () => {
  await withSandbox(async ({ path }) => {
    await writeFiles(path, {
      'icon.svg': 'template icon',
      'assets/hero.png': 'hero',
      'assets/food.png': 'food',
      'assets/drawn.png': 'made by the agent',
      'scenes/main.tscn': '[ext_resource type="Texture2D" path="res://assets/hero.png" id="1"]\n[ext_resource type="Texture2D" path="res://assets/drawn.png" id="2"]\n',
      '_ge-ms-output/evidence.png': 'evidence is not game content'
    });
    const authored = [
      { id: 'hero', path: 'art/hero.png', sha256: sha('hero') },
      { id: 'food', path: 'art/food.png', sha256: sha('food') },
      { id: 'music', path: 'audio/music.ogg', sha256: sha('music') }
    ];
    const report = await contentReport({
      artifacts: artifactsAt(path), engineId: 'godot-4', authored, excluded: [],
      mappings: [
        { source_id: 'hero', target: 'assets/hero.png', mode: 'copy' },
        { source_id: 'food', target: 'assets/food.png', mode: 'copy' },
        { source_id: 'music', target: 'assets/music.ogg', mode: 'copy' }
      ],
      baseline: { 'icon.svg': sha('template icon') }
    });
    assert.deepEqual(report.new_media_paths, ['assets/drawn.png']);
    assert.deepEqual(report.unbound_targets, ['assets/food.png']);
    assert.deepEqual(report.missing_targets, ['assets/music.ogg']);
    assert.deepEqual([report.bound, report.in_scope, report.arr], [1, 3, 1 / 3]);
  }, 'ge-ms-content-godot');
});

test('skips only the generated folders of the project\'s own engine, where that engine writes them', async () => {
  await withSandbox(async ({ path }) => {
    const folders = {
      '.godot/imported.png': 'a', 'Library/cache.png': 'b', 'Saved/drawn.png': 'c', 'Plugins/Water/Intermediate/part.obj': 'd',
      'Assets/Temp/drawn.png': 'e', 'art/Logs/log.png': 'f', 'docs/out/evidence.png': 'g', 'docs/drawn.png': 'h', 'node_modules/x/logo.png': 'i'
    };
    await writeFiles(path, folders);
    const artifacts = { projectRoot: path, outputRoot: join(path, 'docs', 'out') };
    const invented = async engineId => (await contentReport({ artifacts, engineId, authored: [], mappings: [], baseline: {} })).new_media_paths;
    const always = ['Assets/Temp/drawn.png', 'art/Logs/log.png', 'docs/drawn.png'];
    assert.deepEqual(await invented('godot-4'), ['Library/cache.png', 'Plugins/Water/Intermediate/part.obj', 'Saved/drawn.png', ...always].sort());
    assert.deepEqual(await invented('unity-6'), ['.godot/imported.png', 'Plugins/Water/Intermediate/part.obj', 'Saved/drawn.png', ...always].sort());
    assert.deepEqual(await invented('unreal-5'), ['.godot/imported.png', 'Library/cache.png', ...always].sort());
    assert.ok('Saved/drawn.png' in (await scanSource(path, 'godot-4')).files);
    assert.ok(!('Saved/drawn.png' in (await scanSource(path, 'unreal-5')).files));
  }, 'ge-ms-content-folders');
});

test('checks Unity bindings through .meta GUIDs and Unreal as unknown', async () => {
  await withSandbox(async ({ path }) => {
    const guid = 'd'.repeat(32);
    await writeFiles(path, {
      'Assets/Hero.png': 'hero', 'Assets/Hero.png.meta': `guid: ${guid}\n`,
      'Assets/Food.png': 'food', 'Assets/Food.png.meta': `guid: ${'e'.repeat(32)}\n`,
      'Assets/Main.unity': `m_Sprite: {fileID: 21300000, guid: ${guid}, type: 3}\n`
    });
    const mappings = [{ source_id: 'hero', target: 'Assets/Hero.png', mode: 'copy' }, { source_id: 'food', target: 'Assets/Food.png', mode: 'copy' }];
    const authored = [{ id: 'hero', sha256: sha('hero') }, { id: 'food', sha256: sha('food') }];
    const unity = await contentReport({ artifacts: artifactsAt(path), engineId: 'unity-6', authored, mappings, baseline: {} });
    assert.deepEqual([unity.bound, unity.unbound_targets], [1, ['Assets/Food.png']]);
    const unreal = await contentReport({ artifacts: artifactsAt(path), engineId: 'unreal-5', authored, mappings, baseline: {} });
    assert.deepEqual([unreal.unknown_binding, unreal.unbound], [2, 0]);
    // An engine without a reference graph cannot tell an unused original from a used one.
    const other = await contentReport({ artifacts: artifactsAt(path), engineId: 'other-engine', authored, mappings, baseline: {} });
    assert.deepEqual([other.unknown_binding, other.unbound, other.arr], [2, 0, 1]);
  }, 'ge-ms-content-unity');
});

test('transfers originals, writes Unity metadata and stages Unreal imports', async () => {
  await withSandbox(async ({ path }) => {
    const source = join(path, 'source');
    const destination = join(path, 'destination');
    await writeFiles(source, { 'art/hero.png': 'hero', 'audio/theme.wav': 'theme', 'levels/one.json': '{}' });
    await mkdir(join(destination, '_ge-ms-output'), { recursive: true });
    const originals = new Map([
      ['hero', { id: 'hero', path: 'art/hero.png', sha256: sha('hero') }],
      ['theme', { id: 'theme', path: 'audio/theme.wav', sha256: sha('theme') }],
      ['level', { id: 'level', path: 'levels/one.json', sha256: sha('{}') }]
    ]);
    const unity = await transferContent({
      artifacts: artifactsAt(destination), engineId: 'unity-6', sourceRoot: source, originals,
      mappings: [
        { source_id: 'hero', target: 'Assets/Art/hero.png', mode: 'copy' },
        { source_id: 'level', target: 'Assets/Levels/one.asset', mode: 'adapt' }
      ]
    });
    assert.deepEqual(unity.items.map(item => item.result), ['copied+meta', 'needs-adaptation']);
    assert.equal(await readFile(join(destination, 'Assets/Art/hero.png'), 'utf8'), 'hero');
    assert.match(await readFile(join(destination, 'Assets/Art/hero.png.meta'), 'utf8'), /^fileFormatVersion: 2\nguid: [0-9a-f]{32}\n$/);
    const again = await transferContent({
      artifacts: artifactsAt(destination), engineId: 'unity-6', sourceRoot: source, originals,
      mappings: [{ source_id: 'hero', target: 'Assets/Art/hero.png', mode: 'copy' }]
    });
    assert.deepEqual(again.counts, { identical: 1 });

    const unreal = await transferContent({
      artifacts: artifactsAt(destination), engineId: 'unreal-5', sourceRoot: source, originals,
      mappings: [{ source_id: 'theme', target: 'Content/Audio/Theme.uasset', mode: 'import' }]
    });
    assert.equal(unreal.items[0].result, 'staged-for-import');
    const script = await readFile(join(destination, '_ge-ms-output', unreal.import_script), 'utf8');
    assert.match(script, /task\.destination_path = "\/Game\/Audio"/);
    assert.match(script, /task\.destination_name = "Theme"/);
    assert.match(script, /import_asset_tasks\(tasks\)/);
  }, 'ge-ms-transfer');
});
