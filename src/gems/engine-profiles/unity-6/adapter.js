import { createHash } from 'node:crypto';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { addReference, exists, lineOf, listFiles, readText, toPosix } from '../../project-files.js';

/** Serialized Unity files that reference assets by GUID. */
const serialized = /\.(?:unity|prefab|asset|mat|controller|anim|overrideController)$/i;
const builtinGuid = guid => guid.startsWith('0000000000000000');

export default {
  id: 'unity-6',
  name: 'Unity 6',

  detect: ({ exists: present }) => present('ProjectSettings/ProjectVersion.txt'),

  generatedFolders: ['Library', 'Temp', 'Logs', 'obj'],

  gitignore: [
    '# Unity generated files',
    '[Ll]ibrary/',
    '[Tt]emp/',
    '[Oo]bj/',
    '[Bb]uild/',
    '[Bb]uilds/',
    '[Ll]ogs/',
    '[Uu]ser[Ss]ettings/',
    'MemoryCaptures/',
    'Recordings/'
  ],

  /** Messages of the Unity editor in batch mode and of its asset database. */
  failureSignatures: [
    // Another editor holds the project, or the platform module is not installed.
    ['environment', /cannot open the same project|build target (?:was |is )?unsupported|(?:could ?n[o']t|unable to|failed to) (?:find|locate) (?:the )?unity/i],
    ['import', /broken text pptr|referenced script .{0,80}is missing|cannot open file .*\.(?:prefab|unity)\b/i]
  ],

  async contentKind(file) {
    if (/\.unity$/i.test(file)) return 'map';
    if (/\.(?:anim|controller)$/i.test(file)) return 'animation';
    return null;
  },

  /** Serialized files reference assets through the GUID in each asset's .meta file. */
  async references(files, read) {
    const graph = new Map();
    const byGuid = new Map();
    for (const meta of files.filter(item => item.endsWith('.meta'))) {
      const guid = /^guid:\s*([0-9a-f]{32})/m.exec(await read(meta))?.[1];
      if (guid) byGuid.set(guid, meta.slice(0, -'.meta'.length));
    }
    for (const file of files.filter(item => serialized.test(item))) {
      for (const match of (await read(file)).matchAll(/guid:\s*([0-9a-f]{32})/g)) {
        if (byGuid.has(match[1])) addReference(graph, file, byGuid.get(match[1]));
      }
    }
    return graph;
  },

  /** Every asset needs its .meta, GUIDs must be unique, and serialized references should resolve. */
  async staticChecks(root, files, { skip }) {
    const issues = [];
    const assets = files.filter(file => file.startsWith('Assets/') && !file.endsWith('.meta'));
    for (const file of assets) {
      if (!(await exists(join(root, `${file}.meta`)))) {
        issues.push({ file, severity: 'error', rule: 'unity-meta', message: 'Asset has no .meta file, so Unity will assign a new GUID and break references.' });
      }
    }
    const changed = files.filter(file => serialized.test(file));
    const metaTouched = files.some(file => file.endsWith('.meta')) || assets.length > 0;
    if (!changed.length && !metaTouched) return issues;
    const guids = new Map();
    for (const folder of ['Assets', 'Packages']) {
      for (const meta of await listFiles(root, join(root, folder), name => name.endsWith('.meta'), skip)) {
        const guid = /^guid:\s*([0-9a-f]{32})/m.exec(await readText(join(root, meta)) ?? '')?.[1];
        if (!guid) continue;
        if (guids.has(guid)) {
          issues.push({ file: meta, severity: 'error', rule: 'unity-duplicate-guid', message: `GUID ${guid} is also used by ${guids.get(guid)}.` });
        } else {
          guids.set(guid, meta);
        }
      }
    }
    for (const file of changed) {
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
  },

  /** A transferred asset gets a .meta with a GUID derived from its content ID, so references stay stable across transfers. */
  async afterCopy({ target, mapping }) {
    if (!toPosix(mapping.target).startsWith('Assets/')) return '';
    const meta = `${target}.meta`;
    if (await stat(meta).catch(() => null)) return '';
    const guid = createHash('sha256').update(`gems:${mapping.source_id}`).digest('hex').slice(0, 32);
    await writeFile(meta, `fileFormatVersion: 2\nguid: ${guid}\n`);
    return '+meta';
  }
};
