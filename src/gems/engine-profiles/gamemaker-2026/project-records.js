import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * GameMaker project records without the IDE. GameMaker ignores resources missing from the .yyp and event
 * files missing from an object's eventList, so migrated behavior can vanish silently. Edits are made by
 * copying an entry already present in the project, so they follow the record format of the pinned IDE.
 */
export const eventTypes = { Create: 0, Destroy: 1, Alarm: 2, Step: 3, Collision: 4, Keyboard: 5, Mouse: 6, Other: 7, Draw: 8, KeyPress: 9, KeyRelease: 10, CleanUp: 12, Gesture: 13 };
const eventNames = Object.fromEntries(Object.entries(eventTypes).map(([name, type]) => [type, name]));
export const resourceFolders = ['sprites', 'objects', 'rooms', 'scripts', 'sounds', 'fonts', 'paths', 'shaders', 'tilesets', 'sequences', 'timelines', 'notes', 'extensions', 'animcurves', 'particles'];

/** Strict JSON after removing the trailing commas GameMaker writes. */
export function parseLenientJson(text) {
  return JSON.parse(text.replace(/^﻿/, '').replace(/,(\s*[}\]])/g, '$1'));
}

/** `Step_0.gml` → { type: 3, num: 0 }; `Collision_obj_wall.gml` → { type: 4, num: 0, collision: 'obj_wall' }. */
export function parseEventFile(name) {
  const match = /^([A-Za-z]+)_(.+)\.gml$/.exec(name);
  if (!match || !(match[1] in eventTypes)) return null;
  const type = eventTypes[match[1]];
  if (type === eventTypes.Collision) return { type, num: 0, collision: match[2] };
  return /^\d+$/.test(match[2]) ? { type, num: Number(match[2]) } : null;
}

export function eventFileName({ eventType, eventNum, collisionObjectId }) {
  const name = eventNames[eventType];
  if (!name) return null;
  if (eventType === eventTypes.Collision) return collisionObjectId?.name ? `Collision_${collisionObjectId.name}.gml` : null;
  return `${name}_${eventNum ?? 0}.gml`;
}

/** Index of the bracket that closes the one at `open`, skipping strings. */
function closing(text, open) {
  const pairs = { '[': ']', '{': '}' };
  const stack = [];
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      for (index++; index < text.length && text[index] !== '"'; index++) if (text[index] === '\\') index++;
    } else if (pairs[char]) {
      stack.push(pairs[char]);
    } else if (char === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return index;
    }
  }
  return -1;
}

function arrayOf(text, key) {
  const match = new RegExp(`"${key}"\\s*:\\s*\\[`).exec(text);
  if (!match) return null;
  const open = match.index + match[0].length - 1;
  const end = closing(text, open);
  if (end < 0) return null;
  const firstBrace = text.indexOf('{', open);
  const first = firstBrace >= 0 && firstBrace < end ? text.slice(firstBrace, closing(text, firstBrace) + 1) : null;
  return { open, end, first };
}

/** Append entries before the array's closing bracket, one per line, in the trailing-comma style GameMaker uses. */
function append(text, array, entries) {
  const before = text.slice(0, array.end).replace(/\s*$/, '');
  const indent = (/\n([ \t]*)\{[^\n]*$/m.exec(text.slice(array.open, array.end)) ?? [null, '    '])[1];
  const separator = before.endsWith('[') || before.endsWith(',') ? '' : ',';
  const close = (/\n([ \t]*)$/.exec(text.slice(0, array.end)) ?? [null, ''])[1];
  return `${before}${separator}\n${entries.map(entry => `${indent}${entry},`).join('\n')}\n${close}${text.slice(array.end)}`;
}

const setString = (entry, key, value) => entry.replace(new RegExp(`("${key}"\\s*:\\s*)"[^"]*"`), `$1${JSON.stringify(value)}`);

function resourceEntry(template, name, path) {
  if (!template) return `{"id":{"name":${JSON.stringify(name)},"path":${JSON.stringify(path)},},}`;
  return setString(setString(template, 'name', name), 'path', path);
}

function eventEntry(template, event, objectName) {
  const collision = event.collision ? `{"name":${JSON.stringify(event.collision)},"path":"objects/${event.collision}/${event.collision}.yy",}` : 'null';
  if (!template) return `{"collisionObjectId":${collision},"eventNum":${event.num},"eventType":${event.type},"isDnD":false,}`;
  return template
    .replace(/("eventNum"\s*:\s*)\d+/, `$1${event.num}`)
    .replace(/("eventType"\s*:\s*)\d+/, `$1${event.type}`)
    .replace(/("collisionObjectId"\s*:\s*)(?:null|\{[^{}]*\})/, `$1${collision}`)
    .replace(/("parent"\s*:\s*)\{[^{}]*\}/, `$1{"name":${JSON.stringify(objectName)},"path":"objects/${objectName}/${objectName}.yy",}`);
}

async function list(directory) {
  return readdir(directory, { withFileTypes: true }).catch(() => []);
}

/** Resource records `<folder>/<name>/<name>.yy` present on disk. */
async function resourceRecords(root) {
  const records = [];
  for (const folder of resourceFolders) {
    for (const entry of (await list(join(root, folder))).filter(item => item.isDirectory())) {
      const files = await list(join(root, folder, entry.name));
      if (files.some(file => file.name === `${entry.name}.yy`)) records.push({ folder, name: entry.name, path: `${folder}/${entry.name}/${entry.name}.yy` });
    }
  }
  return records;
}

/** Event files of an object compared with its eventList. */
export async function objectEvents(root, objectName) {
  const folder = join(root, 'objects', objectName);
  const record = await readFile(join(folder, `${objectName}.yy`), 'utf8').catch(() => null);
  if (record === null) return null;
  let listed = [];
  try {
    listed = (parseLenientJson(record).eventList ?? []).map(eventFileName).filter(Boolean);
  } catch {
    return { parseError: true };
  }
  const files = (await list(folder)).filter(entry => entry.isFile() && parseEventFile(entry.name)).map(entry => entry.name);
  return {
    record,
    unregistered: files.filter(name => !listed.includes(name)).sort(),
    missing: listed.filter(name => !files.includes(name)).sort()
  };
}

/**
 * Register what the IDE would otherwise ignore: resource records missing from the .yyp and event files
 * missing from their object's eventList. New entries copy an existing entry of the project.
 */
export async function registerProject(root) {
  const project = (await list(root)).find(entry => entry.isFile() && entry.name.endsWith('.yyp'));
  if (!project) throw new Error('No .yyp at the destination root.');
  const projectPath = join(root, project.name);
  let text = await readFile(projectPath, 'utf8');
  const registered = new Set((parseLenientJson(text).resources ?? []).map(resource => resource.id?.path));
  const missing = (await resourceRecords(root)).filter(record => !registered.has(record.path));
  const resources = arrayOf(text, 'resources');
  if (missing.length) {
    if (!resources) throw new Error(`${project.name} has no resources list.`);
    text = append(text, resources, missing.map(record => resourceEntry(resources.first, record.name, record.path)));
    await writeFile(projectPath, text);
  }

  let template = null;
  const objects = (await list(join(root, 'objects'))).filter(entry => entry.isDirectory()).map(entry => entry.name);
  for (const name of objects) {
    const record = await readFile(join(root, 'objects', name, `${name}.yy`), 'utf8').catch(() => '');
    template ??= arrayOf(record, 'eventList')?.first ?? null;
  }
  const events = [];
  for (const name of objects) {
    const state = await objectEvents(root, name);
    if (!state?.unregistered?.length) continue;
    const array = arrayOf(state.record, 'eventList');
    if (!array) continue;
    const entries = state.unregistered.map(file => eventEntry(array.first ?? template, parseEventFile(file), name));
    await writeFile(join(root, 'objects', name, `${name}.yy`), append(state.record, array, entries));
    events.push(...state.unregistered.map(file => `objects/${name}/${file}`));
  }
  return {
    project: project.name,
    registered_resources: missing.map(record => record.path),
    registered_events: events,
    template: resources?.first ? 'copied from an existing entry' : 'default entry; confirm it in the IDE'
  };
}
