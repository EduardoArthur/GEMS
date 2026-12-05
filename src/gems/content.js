import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, posix, relative, sep } from 'node:path';
import { parseLenientJson } from './static-checks.js';

/**
 * Original content without the model: a deterministic inventory of the source, transfer of mapped files,
 * and the provenance and binding checks that show whether the destination really uses the originals.
 */
export const inventoryFile = 'source-inventory.json';
export const contentReportFile = 'content-report.json';
export const mediaExtensions = new Set([
  '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.tga', '.webp', '.svg', '.psd', '.exr', '.hdr',
  '.wav', '.ogg', '.mp3', '.flac', '.aif', '.aiff', '.ttf', '.otf', '.fnt',
  '.fbx', '.obj', '.gltf', '.glb', '.blend', '.mp4', '.webm', '.ogv'
]);
const skip = new Set(['.git', '.godot', '.import', '.vs', 'Library', 'Temp', 'Logs', 'obj', 'Intermediate', 'Saved', 'DerivedDataCache', 'Binaries', 'node_modules', '_gems']);
const serializedUnity = /\.(?:unity|prefab|asset|mat|controller|anim|overrideController)$/i;

const toPosix = path => path.split(sep).join('/');
export const contentId = path => path.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
const isMedia = path => mediaExtensions.has(extname(path).toLowerCase());

async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function walk(root, exclude = new Set()) {
  const files = [];
  async function visit(directory) {
    let entries = [];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skip.has(entry.name) || exclude.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(toPosix(relative(root, path)));
    }
  }
  await visit(root);
  return files.sort();
}

const text = async path => readFile(path, 'utf8').catch(() => '');

/** References between project files, as the engine resolves them. Returns Map(from -> Set(to)). */
async function referenceGraph(root, files, engineId) {
  const graph = new Map();
  const add = (from, to) => {
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from).add(to);
  };
  if (engineId === 'godot-4') {
    for (const file of files.filter(item => /\.(?:tscn|tres|gd|cs|godot)$/i.test(item))) {
      for (const match of (await text(join(root, file))).matchAll(/"res:\/\/([^"]+?)(?:::[^"]*)?"/g)) add(file, match[1]);
    }
  } else if (engineId === 'gamemaker-2026') {
    for (const file of files.filter(item => /\.yyp?$/i.test(item))) {
      for (const match of (await text(join(root, file))).matchAll(/"path"\s*:\s*"([^"]+)"/g)) add(file, match[1]);
      const [folder, name, own] = file.split('/');
      if (own === `${name}.yy`) {
        for (const member of files.filter(item => item.startsWith(`${folder}/${name}/`) && item !== file)) add(file, member);
      }
    }
  } else if (engineId === 'unity-6') {
    const byGuid = new Map();
    for (const meta of files.filter(item => item.endsWith('.meta'))) {
      const guid = /^guid:\s*([0-9a-f]{32})/m.exec(await text(join(root, meta)))?.[1];
      if (guid) byGuid.set(guid, meta.slice(0, -'.meta'.length));
    }
    for (const file of files.filter(item => serializedUnity.test(item))) {
      for (const match of (await text(join(root, file))).matchAll(/guid:\s*([0-9a-f]{32})/g)) {
        if (byGuid.has(match[1])) add(file, byGuid.get(match[1]));
      }
    }
  }
  return graph;
}

async function classify(root, file, engineId) {
  const extension = extname(file).toLowerCase();
  if (isMedia(file) || (engineId === 'unreal-5' && extension === '.uasset')) return 'asset';
  if (engineId === 'godot-4' && /\.(?:tscn|tres|res)$/.test(extension)) {
    const content = await text(join(root, file));
    if (/type="(?:TileMap|TileMapLayer)"/.test(content)) return 'map';
    if (/\[gd_resource[^\]]*type="(?:SpriteFrames|Animation|AnimationLibrary)"/.test(content)) return 'animation';
    return null;
  }
  if (engineId === 'gamemaker-2026' && extension === '.yy') {
    const [folder, name, own] = file.split('/');
    if (own !== `${name}.yy`) return null;
    if (folder === 'rooms') return 'map';
    if (folder === 'sequences') return 'animation';
    if (folder === 'sprites') {
      try {
        return (parseLenientJson(await text(join(root, file))).frames?.length ?? 0) > 1 ? 'animation' : null;
      } catch {
        return null;
      }
    }
    return null;
  }
  if (engineId === 'unity-6') {
    if (extension === '.unity') return 'map';
    if (extension === '.anim' || extension === '.controller') return 'animation';
  }
  if (engineId === 'unreal-5' && extension === '.umap') return 'map';
  return null;
}

/**
 * Inventory of the source: every file with its hash, the authored content (assets, maps, animations)
 * with the files that reference it, and a revision digest of the whole tree.
 */
export async function scanSource(sourceRoot, engineId) {
  const files = await walk(sourceRoot);
  const hashes = {};
  for (const file of files) hashes[file] = await fileDigest(join(sourceRoot, file));
  const graph = await referenceGraph(sourceRoot, files, engineId);
  const referencedBy = new Map();
  for (const [from, targets] of graph) {
    for (const target of targets) {
      if (!referencedBy.has(target)) referencedBy.set(target, []);
      referencedBy.get(target).push(from);
    }
  }
  const authored = [];
  for (const file of files) {
    const kind = await classify(sourceRoot, file, engineId);
    if (!kind) continue;
    const users = referencedBy.get(file) ?? [];
    authored.push({ id: contentId(file), kind, path: file, sha256: hashes[file], used: users.length > 0, referenced_by: users.slice(0, 5) });
  }
  const revision = createHash('sha256').update(JSON.stringify(Object.entries(hashes))).digest('hex');
  return {
    schema_version: 1, source_engine: engineId, source_revision: revision, scanned_at: new Date().toISOString(),
    totals: { files: files.length, authored: authored.length, unused: authored.filter(item => !item.used).length },
    authored_content: authored,
    files: hashes,
    scripts: files.filter(file => /\.(?:gd|cs|gml|cpp|h|js|lua|py)$/i.test(file))
  };
}

/** Media files in the destination with their hashes. */
export async function destinationMedia(projectRoot, outputFolder) {
  const media = {};
  for (const file of (await walk(projectRoot, new Set([outputFolder.split('/')[0]]))).filter(isMedia)) {
    media[file] = await fileDigest(join(projectRoot, file));
  }
  return media;
}

const unrealPackage = target => {
  const path = target.replace(/\.uasset$/i, '');
  const folder = posix.dirname(path).replace(/^Content(?=\/|$)/, '/Game');
  return { destination_path: folder === '.' ? '/Game' : folder, destination_name: posix.basename(path) };
};

function unrealImportScript(tasks) {
  const lines = [
    'import unreal',
    '',
    '# Generated by gems assets transfer. Run with:',
    '# UnrealEditor-Cmd.exe <project.uproject> -run=pythonscript -script=<this file>',
    'tasks = []'
  ];
  for (const task of tasks) {
    lines.push(
      'task = unreal.AssetImportTask()',
      `task.filename = ${JSON.stringify(task.filename)}`,
      `task.destination_path = ${JSON.stringify(task.destination_path)}`,
      `task.destination_name = ${JSON.stringify(task.destination_name)}`,
      'task.automated = True',
      'task.save = True',
      'tasks.append(task)'
    );
  }
  lines.push('unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks(tasks)', '');
  return lines.join('\n');
}

/**
 * Copy the mapped originals of one unit into the destination. `copy` and same-format `import` move the
 * bytes; Unity assets get a .meta with a stable GUID; Unreal imports are staged with a Python import script;
 * `adapt` is reported for the implementer.
 */
export async function transferContent({ artifacts, engineId, sourceRoot, mappings, originals }) {
  const items = [];
  const unrealTasks = [];
  for (const mapping of mappings) {
    const original = originals.get(mapping.source_id);
    const from = join(sourceRoot, original.path);
    const target = artifacts.destinationPath(mapping.target);
    const sameFormat = extname(original.path).toLowerCase() === extname(mapping.target).toLowerCase();
    let result;
    if (mapping.mode === 'adapt') {
      result = 'needs-adaptation';
    } else if (mapping.mode === 'import' && !sameFormat) {
      if (engineId !== 'unreal-5') {
        result = 'needs-adaptation';
      } else {
        const staged = join(artifacts.outputRoot, 'import-staging', original.path);
        await mkdir(dirname(staged), { recursive: true });
        await copyFile(from, staged);
        unrealTasks.push({ filename: staged, ...unrealPackage(mapping.target) });
        result = 'staged-for-import';
      }
    } else {
      const current = await fileDigest(target).catch(() => null);
      if (current === original.sha256) {
        result = 'identical';
      } else {
        await mkdir(dirname(target), { recursive: true });
        await copyFile(from, target);
        result = 'copied';
      }
      if (engineId === 'unity-6' && toPosix(mapping.target).startsWith('Assets/')) {
        const meta = `${target}.meta`;
        if (!(await stat(meta).catch(() => null))) {
          const guid = createHash('sha256').update(`gems:${mapping.source_id}`).digest('hex').slice(0, 32);
          await writeFile(meta, `fileFormatVersion: 2\nguid: ${guid}\n`);
          result += '+meta';
        }
      }
    }
    items.push({ source_id: mapping.source_id, source: original.path, target: mapping.target, mode: mapping.mode, result });
  }
  let importScript = null;
  if (unrealTasks.length) {
    importScript = 'unreal-import.py';
    await writeFile(join(artifacts.outputRoot, importScript), unrealImportScript(unrealTasks));
  }
  const counts = {};
  for (const item of items) counts[item.result] = (counts[item.result] ?? 0) + 1;
  return { items, counts, import_script: importScript };
}

/** The report without its path lists, for state and history records. */
export function contentSummary(report) {
  const omitted = new Set(['new_media_paths', 'unbound_targets', 'missing_targets']);
  return Object.fromEntries(Object.entries(report).filter(([key]) => !omitted.has(key)));
}

/** Destination files that reference each path, by the destination engine's rules. */
async function destinationReferences(projectRoot, outputFolder, engineId) {
  const files = await walk(projectRoot, new Set([outputFolder.split('/')[0]]));
  const graph = await referenceGraph(projectRoot, files, engineId);
  const referenced = new Set();
  for (const targets of graph.values()) for (const target of targets) referenced.add(target);
  return referenced;
}

/**
 * Provenance and binding of original content in the destination.
 * - new media: destination media that is neither in the install baseline, nor a mapping target, nor a
 *   byte-identical copy of an original;
 * - binding: each preserved target is referenced by a scene, resource, script or project record
 *   (unknown for Unreal, whose assets are binary).
 */
export async function contentReport({ artifacts, engineId, authored, excluded = [], mappings, baseline }) {
  const outputFolder = toPosix(relative(artifacts.projectRoot, artifacts.outputRoot));
  const media = await destinationMedia(artifacts.projectRoot, outputFolder);
  const originalHashes = new Set(authored.map(item => item.sha256));
  const targets = new Set(mappings.filter(mapping => mapping.target).map(mapping => toPosix(mapping.target)));
  const newMedia = Object.entries(media)
    .filter(([path, digest]) => !targets.has(path) && !originalHashes.has(digest) && baseline?.[path] !== digest)
    .map(([path]) => path);
  const references = engineId === 'unreal-5' ? null : await destinationReferences(artifacts.projectRoot, outputFolder, engineId);
  const exists = async path => Boolean(await stat(join(artifacts.projectRoot, path)).catch(() => null));
  const items = [];
  for (const mapping of mappings.filter(item => item.mode !== 'exception')) {
    const target = toPosix(mapping.target);
    const present = await exists(target);
    const binding = !present ? 'missing' : references === null ? 'unknown' : references.has(target) ? 'bound' : 'unbound';
    items.push({ source_id: mapping.source_id, target, binding });
  }
  const count = binding => items.filter(item => item.binding === binding).length;
  // `authored` is already the content in scope; excluded items are reported separately.
  const inScope = authored.length;
  const reused = count('bound') + count('unknown');
  return {
    in_scope: inScope,
    excluded: excluded.length,
    exceptions: mappings.filter(item => item.mode === 'exception').length,
    preserved: items.length,
    bound: count('bound'),
    unbound: count('unbound'),
    missing: count('missing'),
    unknown_binding: count('unknown'),
    new_media: newMedia.length,
    arr: inScope ? reused / inScope : null,
    baseline_known: Boolean(baseline),
    new_media_paths: newMedia.slice(0, 20),
    unbound_targets: items.filter(item => item.binding === 'unbound').map(item => item.target).slice(0, 20),
    missing_targets: items.filter(item => item.binding === 'missing').map(item => item.target).slice(0, 20)
  };
}

