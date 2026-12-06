import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { eventFileName, objectEvents, parseEventFile, parseLenientJson, registerProject } from '../../src/gems/engine-profiles/gamemaker-2026/project-records.js';
import { staticChecks } from '../../src/gems/static-checks.js';
import { withSandbox } from '../helpers/sandbox.js';

async function files(root, entries) {
  for (const [name, content] of Object.entries(entries)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
}

const project = [
  '{',
  '  "resources":[',
  '    {"id":{"name":"spr_head","path":"sprites/spr_head/spr_head.yy",},"order":1,},',
  '    {"id":{"name":"obj_snake","path":"objects/obj_snake/obj_snake.yy",},"order":2,},',
  '  ],',
  '  "resourceType":"GMProject",',
  '}',
  ''
].join('\n');

const snake = [
  '{',
  '  "eventList":[',
  '    {"isDnD":false,"eventNum":0,"eventType":0,"collisionObjectId":null,"parent":{"name":"obj_snake","path":"objects/obj_snake/obj_snake.yy",},"resourceType":"GMEvent",},',
  '  ],',
  '  "name":"obj_snake",',
  '}',
  ''
].join('\n');

test('maps event files to eventList entries and back', () => {
  assert.deepEqual(parseEventFile('Step_2.gml'), { type: 3, num: 2 });
  assert.deepEqual(parseEventFile('Draw_64.gml'), { type: 8, num: 64 });
  assert.deepEqual(parseEventFile('Collision_obj_wall.gml'), { type: 4, num: 0, collision: 'obj_wall' });
  assert.equal(parseEventFile('obj_snake.yy'), null);
  assert.equal(parseEventFile('Helper_x.gml'), null);
  assert.equal(eventFileName({ eventType: 2, eventNum: 1 }), 'Alarm_1.gml');
  assert.equal(eventFileName({ eventType: 4, collisionObjectId: { name: 'obj_food' } }), 'Collision_obj_food.gml');
  assert.equal(eventFileName({ eventType: 12, eventNum: 0 }), 'CleanUp_0.gml');
});

test('reports event files the IDE would ignore and registers them with the project records', async () => {
  await withSandbox(async ({ path }) => {
    await files(path, {
      'Snake.yyp': project,
      'sprites/spr_head/spr_head.yy': '{"name":"spr_head",}',
      'objects/obj_snake/obj_snake.yy': snake,
      'objects/obj_snake/Create_0.gml': 'dir = 0;',
      'objects/obj_snake/Step_0.gml': 'x += 1;',
      'objects/obj_snake/Collision_obj_food.gml': 'score += 1;',
      'objects/obj_food/obj_food.yy': '{\n  "eventList":[],\n  "name":"obj_food",\n}\n',
      'objects/obj_food/Alarm_0.gml': 'instance_destroy();',
      'rooms/rm_one/rm_one.yy': '{"name":"rm_one",}'
    });
    const before = await staticChecks('gamemaker-2026', path, ['objects/obj_snake/Step_0.gml', 'objects/obj_food/Alarm_0.gml', 'Snake.yyp']);
    assert.deepEqual(before.map(issue => `${issue.rule}:${issue.file}`).sort(), [
      'gamemaker-event-unregistered:objects/obj_food/Alarm_0.gml',
      'gamemaker-event-unregistered:objects/obj_snake/Collision_obj_food.gml',
      'gamemaker-event-unregistered:objects/obj_snake/Step_0.gml',
      'gamemaker-registration:objects/obj_food/obj_food.yy',
      'gamemaker-registration:rooms/rm_one/rm_one.yy'
    ]);

    const result = await registerProject(path);
    assert.deepEqual(result.registered_resources.sort(), ['objects/obj_food/obj_food.yy', 'rooms/rm_one/rm_one.yy']);
    assert.deepEqual(result.registered_events.sort(), [
      'objects/obj_food/Alarm_0.gml', 'objects/obj_snake/Collision_obj_food.gml', 'objects/obj_snake/Step_0.gml'
    ]);

    const yyp = await readFile(join(path, 'Snake.yyp'), 'utf8');
    assert.match(yyp, /\n {4}\{"id":\{"name":"rm_one","path":"rooms\/rm_one\/rm_one\.yy",\},"order":1,\},\n {2}\],/);
    assert.equal(parseLenientJson(yyp).resources.length, 4);
    const snakeEvents = parseLenientJson(await readFile(join(path, 'objects/obj_snake/obj_snake.yy'), 'utf8')).eventList;
    assert.deepEqual(snakeEvents.map(event => eventFileName(event)).sort(), ['Collision_obj_food.gml', 'Create_0.gml', 'Step_0.gml']);
    assert.ok(snakeEvents.every(event => event.resourceType === 'GMEvent' && event.parent.name === 'obj_snake'));
    const foodEvents = parseLenientJson(await readFile(join(path, 'objects/obj_food/obj_food.yy'), 'utf8')).eventList;
    assert.deepEqual(foodEvents.map(event => [event.eventType, event.eventNum, event.parent.name]), [[2, 0, 'obj_food']]);

    assert.deepEqual(await staticChecks('gamemaker-2026', path, ['objects/obj_snake/Step_0.gml', 'objects/obj_food/Alarm_0.gml', 'Snake.yyp']), []);
    assert.deepEqual((await objectEvents(path, 'obj_snake')).unregistered, []);
    assert.deepEqual((await registerProject(path)).registered_resources, []);
  }, 'gems-gamemaker');
});
