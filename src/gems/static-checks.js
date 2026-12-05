import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { objectEvents, parseLenientJson } from './gamemaker.js';

export { parseLenientJson };

/**
 * Deterministic project checks that need no engine installation. They resolve the references the engine
 * would resolve when it loads the project: missing files, unregistered resources and malformed records.
 * Each issue has a severity: errors fail the quick check, warnings are reported only.
 */

const toPosix = path => path.split(sep).join('/');

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readText(path) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

async function listFiles(root, directory, filter, skip = new Set(['.git', '_gems', '.godot', 'Library', 'Temp', 'Intermediate', 'Saved', 'DerivedDataCache'])) {
  const files = [];
  let entries = [];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (skip.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(root, path, filter, skip));
    else if (entry.isFile() && filter(entry.name)) files.push(toPosix(relative(root, path)));
  }
  return files;
}

async function references(root, file, text, pattern, resolvePath, rule) {
  const issues = [];
  for (const match of text.matchAll(pattern)) {
    const target = resolvePath(match[1]);
    if (target && !(await exists(join(root, target)))) {
      issues.push({ file, line: lineOf(text, match.index), severity: 'error', rule, message: `References a missing file: ${match[1]}` });
    }
  }
  return issues;
}


const godotPath = value => (value.startsWith('res://') ? value.slice('res://'.length).split('::')[0] : null);

async function godot(root, files) {
  const issues = [];
  for (const file of files) {
    const text = await readText(join(root, file));
    if (text === null) continue;
    if (/\.(?:tscn|tres)$/i.test(file)) {
      issues.push(...await references(root, file, text, /\[ext_resource[^\]]*?\bpath="([^"]+)"/g, godotPath, 'godot-ext-resource'));
    } else if (/\.gd$/i.test(file)) {
      issues.push(...await references(root, file, text, /\b(?:preload|load)\(\s*"([^"]+)"\s*\)/g, godotPath, 'godot-script-load'));
      issues.push(...await references(root, file, text, /^extends\s+"([^"]+)"/gm, godotPath, 'godot-extends'));
    } else if (basename(file) === 'project.godot') {
      issues.push(...await references(root, file, text, /^run\/main_scene="([^"]+)"/gm, godotPath, 'godot-main-scene'));
      issues.push(...await references(root, file, text, /^\w+="\*?(res:\/\/[^"]+)"/gm, value => (/\.(?:gd|tscn|cs)$/.test(value) ? godotPath(value) : null), 'godot-autoload'));
    }
  }
  return issues;
}

const gameMakerFolders = ['sprites', 'objects', 'rooms', 'scripts', 'sounds', 'fonts', 'paths', 'shaders', 'tilesets', 'sequences', 'timelines', 'notes', 'extensions', 'animcurves', 'particles'];

async function gameMaker(root, files) {
  const issues = [];
  for (const file of files.filter(item => /\.yyp?$/i.test(item))) {
    const text = await readText(join(root, file));
    if (text === null) continue;
    try {
      parseLenientJson(text);
    } catch (error) {
      issues.push({ file, severity: 'error', rule: 'gamemaker-parse', message: `Not a valid GameMaker record: ${error.message}` });
      continue;
    }
    issues.push(...await references(root, file, text, /"path"\s*:\s*"([^"]+\.yy)"/g, value => value, 'gamemaker-resource-path'));
  }
  const objects = new Set(files.map(file => /^objects\/([^/]+)\//.exec(file)?.[1]).filter(Boolean));
  for (const name of objects) {
    const events = await objectEvents(root, name);
    if (!events || events.parseError) continue;
    for (const file of events.unregistered) {
      issues.push({
        file: `objects/${name}/${file}`, severity: 'error', rule: 'gamemaker-event-unregistered',
        message: 'Event file is not in the object\'s eventList, so GameMaker ignores it. Run gems project register.'
      });
    }
    for (const file of events.missing) {
      issues.push({ file: `objects/${name}/${name}.yy`, severity: 'error', rule: 'gamemaker-event-missing', message: `eventList names ${file}, which does not exist.` });
    }
  }
  const touched = files.some(file => /\.yyp?$/i.test(file));
  const projects = touched ? await listFiles(root, root, name => name.endsWith('.yyp'), new Set(['.git', '_gems', ...gameMakerFolders])) : [];
  for (const project of projects.filter(path => !path.includes('/'))) {
    const text = await readText(join(root, project));
    let registered;
    try {
      registered = new Set(parseLenientJson(text).resources?.map(resource => resource.id?.path).filter(Boolean));
    } catch {
      continue;
    }
    for (const folder of gameMakerFolders) {
      for (const record of await listFiles(root, join(root, folder), name => name.endsWith('.yy'))) {
        const [, name, own] = record.split('/');
        if (own === `${name}.yy` && !registered.has(record)) {
          issues.push({ file: record, severity: 'error', rule: 'gamemaker-registration', message: `Resource is not registered in ${project}.` });
        }
      }
    }
  }
  return issues;
}

const builtinGuid = guid => guid.startsWith('0000000000000000');

async function unity(root, files) {
  const issues = [];
  const assets = files.filter(file => file.startsWith('Assets/') && !file.endsWith('.meta'));
  for (const file of assets) {
    if (!(await exists(join(root, `${file}.meta`)))) {
      issues.push({ file, severity: 'error', rule: 'unity-meta', message: 'Asset has no .meta file, so Unity will assign a new GUID and break references.' });
    }
  }
  const serialized = files.filter(file => /\.(?:unity|prefab|asset|mat|controller|anim|overrideController)$/i.test(file));
  const metaTouched = files.some(file => file.endsWith('.meta')) || assets.length > 0;
  if (!serialized.length && !metaTouched) return issues;
  const guids = new Map();
  for (const folder of ['Assets', 'Packages']) {
    for (const meta of await listFiles(root, join(root, folder), name => name.endsWith('.meta'))) {
      const guid = /^guid:\s*([0-9a-f]{32})/m.exec(await readText(join(root, meta)) ?? '')?.[1];
      if (!guid) continue;
      if (guids.has(guid)) {
        issues.push({ file: meta, severity: 'error', rule: 'unity-duplicate-guid', message: `GUID ${guid} is also used by ${guids.get(guid)}.` });
      } else {
        guids.set(guid, meta);
      }
    }
  }
  for (const file of serialized) {
    const text = await readText(join(root, file));
    if (text === null) continue;
    for (const match of text.matchAll(/guid:\s*([0-9a-f]{32})/g)) {
      if (!builtinGuid(match[1]) && !guids.has(match[1])) {
        issues.push({
          file, line: lineOf(text, match.index), severity: 'warning', rule: 'unity-guid',
          message: `GUID ${match[1]} does not match a .meta in Assets or Packages (missing asset, or an asset from a package cache).`
        });
      }
    }
  }
  return issues;
}

async function unreal(root, files) {
  const issues = [];
  for (const file of files.filter(item => item.endsWith('.uproject'))) {
    let project;
    try {
      project = JSON.parse(await readText(join(root, file)));
    } catch (error) {
      issues.push({ file, severity: 'error', rule: 'unreal-uproject', message: `Invalid .uproject JSON: ${error.message}` });
      continue;
    }
    for (const module of project.Modules ?? []) {
      const build = `Source/${module.Name}/${module.Name}.Build.cs`;
      if (!(await exists(join(root, dirname(file), build)))) {
        issues.push({ file, severity: 'error', rule: 'unreal-module', message: `Module ${module.Name} has no ${build}.` });
      }
    }
  }
  for (const file of files.filter(item => /\.h$/i.test(item))) {
    const text = await readText(join(root, file));
    if (text === null || !/\bU(?:CLASS|STRUCT|ENUM|INTERFACE)\s*\(/.test(text)) continue;
    const generated = `${basename(file, extname(file))}.generated.h`;
    const includes = [...text.matchAll(/^\s*#include\s+["<]([^">]+)[">]/gm)].map(match => match[1]);
    if (!includes.includes(generated)) {
      issues.push({ file, severity: 'error', rule: 'unreal-generated-include', message: `Reflected types need #include "${generated}".` });
    } else if (includes.at(-1) !== generated) {
      issues.push({ file, severity: 'error', rule: 'unreal-generated-include', message: `#include "${generated}" must be the last include.` });
    }
  }
  return issues;
}

async function generic(root, files) {
  const issues = [];
  for (const file of files.filter(item => /\.json$/i.test(item))) {
    const text = await readText(join(root, file));
    if (text === null) continue;
    try {
      JSON.parse(text.replace(/^﻿/, ''));
    } catch (error) {
      issues.push({ file, severity: 'error', rule: 'json', message: `Invalid JSON: ${error.message}` });
    }
  }
  return issues;
}

const byEngine = { 'godot-4': godot, 'gamemaker-2026': gameMaker, 'unity-6': unity, 'unreal-5': unreal };

/** Run the destination engine's static checks over the given project-relative files. */
export async function staticChecks(engineId, projectRoot, files) {
  const present = [];
  for (const file of files) {
    if (await exists(join(projectRoot, file))) present.push(toPosix(file));
  }
  const engine = byEngine[engineId];
  return [...await generic(projectRoot, present), ...(engine ? await engine(projectRoot, present) : [])];
}
