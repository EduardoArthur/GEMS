import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { engineAdapter, projectSkip } from './engine-adapters.js';
import { isScript } from './languages.js';
import { toPosix } from './project-files.js';

/**
 * Original content without the model: a deterministic inventory of the source, transfer of mapped files,
 * and the provenance and binding checks that show whether the destination really uses the originals.
 * What differs per engine (content records, reference graph, transfer extras) comes from its adapter.
 */
export const inventoryFile = 'source-inventory.json';
export const contentReportFile = 'content-report.json';
export const mediaExtensions = new Set([
  '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.tga', '.webp', '.svg', '.psd', '.exr', '.hdr',
  '.wav', '.ogg', '.mp3', '.flac', '.aif', '.aiff', '.ttf', '.otf', '.fnt',
  '.fbx', '.obj', '.gltf', '.glb', '.blend', '.mp4', '.webm', '.ogv'
]);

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
      if (projectSkip.has(entry.name) || exclude.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(toPosix(relative(root, path)));
    }
  }
  await visit(root);
  return files.sort();
}

const reader = root => file => readFile(join(root, file), 'utf8').catch(() => '');

/** Media is content for every engine; the adapter recognizes the engine's maps, animations and native assets. */
async function contentKind(adapter, file, read) {
  if (isMedia(file)) return 'asset';
  return adapter.contentKind ? adapter.contentKind(file, read) : null;
}

/**
 * Inventory of the source: every file with its hash, the authored content (assets, maps, animations)
 * with the files that reference it, and a revision digest of the whole tree.
 */
export async function scanSource(sourceRoot, engineId, adapter = engineAdapter(engineId)) {
  const read = reader(sourceRoot);
  const files = await walk(sourceRoot, new Set(adapter.generatedFolders ?? []));
  const hashes = {};
  for (const file of files) hashes[file] = await fileDigest(join(sourceRoot, file));
  const graph = adapter.references ? await adapter.references(files, read) : new Map();
  const referencedBy = new Map();
  for (const [from, targets] of graph) {
    for (const target of targets) {
      if (!referencedBy.has(target)) referencedBy.set(target, []);
      referencedBy.get(target).push(from);
    }
  }
  const authored = [];
  for (const file of files) {
    const kind = await contentKind(adapter, file, read);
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
    scripts: files.filter(file => isScript(file) || Boolean(adapter.languageOf?.(file)))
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

/**
 * Copy the mapped originals of one unit into the destination. `copy` and same-format `import` move the
 * bytes, followed by the adapter's extra step (Unity writes a .meta). An `import` into another format is
 * staged for the engine's importer when the adapter has one (Unreal); otherwise, like `adapt`, it is
 * reported for the implementer.
 */
export async function transferContent({ artifacts, engineId, sourceRoot, mappings, originals }) {
  const adapter = engineAdapter(engineId);
  const items = [];
  const imports = [];
  for (const mapping of mappings) {
    const original = originals.get(mapping.source_id);
    const from = join(sourceRoot, original.path);
    const target = artifacts.destinationPath(mapping.target);
    const sameFormat = extname(original.path).toLowerCase() === extname(mapping.target).toLowerCase();
    let result;
    if (mapping.mode === 'adapt') {
      result = 'needs-adaptation';
    } else if (mapping.mode === 'import' && !sameFormat) {
      if (!adapter.nativeImport) {
        result = 'needs-adaptation';
      } else {
        const staged = join(artifacts.outputRoot, 'import-staging', original.path);
        await mkdir(dirname(staged), { recursive: true });
        await copyFile(from, staged);
        imports.push(adapter.nativeImport.task(mapping, staged));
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
      if (adapter.afterCopy) result += await adapter.afterCopy({ target, mapping });
    }
    items.push({ source_id: mapping.source_id, source: original.path, target: mapping.target, mode: mapping.mode, result });
  }
  let importScript = null;
  if (imports.length) {
    importScript = adapter.nativeImport.file;
    await writeFile(join(artifacts.outputRoot, importScript), adapter.nativeImport.script(imports));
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

/** Destination files referenced by any project file, by the engine's rules; null when the adapter cannot read references. */
async function destinationReferences(adapter, projectRoot, outputFolder) {
  if (!adapter.references) return null;
  const files = await walk(projectRoot, new Set([outputFolder.split('/')[0]]));
  const graph = await adapter.references(files, reader(projectRoot));
  const referenced = new Set();
  for (const targets of graph.values()) for (const target of targets) referenced.add(target);
  return referenced;
}

/**
 * Provenance and binding of original content in the destination.
 * - new media: destination media that is neither in the install baseline, nor a mapping target, nor a
 *   byte-identical copy of an original;
 * - binding: each preserved target is referenced by a scene, resource, script or project record. It is
 *   `unknown` when the adapter cannot read references (Unreal assets are binary).
 */
export async function contentReport({ artifacts, engineId, authored, excluded = [], mappings, baseline }) {
  const outputFolder = toPosix(relative(artifacts.projectRoot, artifacts.outputRoot));
  const media = await destinationMedia(artifacts.projectRoot, outputFolder);
  const originalHashes = new Set(authored.map(item => item.sha256));
  const targets = new Set(mappings.filter(mapping => mapping.target).map(mapping => toPosix(mapping.target)));
  const newMedia = Object.entries(media)
    .filter(([path, digest]) => !targets.has(path) && !originalHashes.has(digest) && baseline?.[path] !== digest)
    .map(([path]) => path);
  const references = await destinationReferences(engineAdapter(engineId), artifacts.projectRoot, outputFolder);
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
