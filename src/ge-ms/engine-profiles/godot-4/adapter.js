import { basename, join } from 'node:path';
import { addReference, missingReferences, readText } from '../../shared/project-files.js';
import { prepareExportPresets } from './export-presets.js';

/** Godot resolves `res://` paths from the project root; `::` names a sub-resource inside a file. */
const resPath = value => (value.startsWith('res://') ? value.slice('res://'.length).split('::')[0] : null);

export default {
  id: 'godot-4',
  name: 'Godot 4',

  detect: ({ rootFiles }) => rootFiles.includes('project.godot'),

  generatedFolders: ['.godot', '.import'],

  gitignore: [
    '# Godot 4+ generated files',
    '.godot/',
    '/android/',
    '',
    '# C# / Mono build artifacts',
    '.mono/',
    'bin/',
    'obj/',
    '',
    '# Local game exports and packages',
    '/export/',
    '/exports/',
    '/build/',
    '/builds/',
    '*.pck',
    '*.apk',
    '*.aab',
    '*.ipa'
  ],

  /** Messages of the Godot editor, importer and exporter. */
  failureSignatures: [
    ['environment', /no export template|export templates? (?:are |is )?(?:missing|not (?:found|installed))|export template .*not found/i],
    // A new project has no export preset until one is added in Project > Export.
    ['environment', /(?:doesn'?t|does not) have an? [`'"]?export_presets\.cfg|invalid export preset name/i],
    ['environment', /(?:could ?n[o']t|unable to|failed to) (?:find|locate) (?:the )?godot/i],
    ['import', /failed loading resource|resource file not found|cannot open file .*\.(?:tscn|tres|res|import)\b/i]
  ],

  /** A new project has no `export_presets.cfg`: add the presets the recorded export commands name. */
  prepareEnvironment: prepareExportPresets,

  /** Tile maps and sprite-frame or animation resources are authored content. */
  async contentKind(file, read) {
    if (!/\.(?:tscn|tres|res)$/i.test(file)) return null;
    const content = await read(file);
    if (/type="(?:TileMap|TileMapLayer)"/.test(content)) return 'map';
    if (/\[gd_resource[^\]]*type="(?:SpriteFrames|Animation|AnimationLibrary)"/.test(content)) return 'animation';
    return null;
  },

  async references(files, read) {
    const graph = new Map();
    for (const file of files.filter(item => /\.(?:tscn|tres|gd|cs|godot)$/i.test(item))) {
      for (const match of (await read(file)).matchAll(/"res:\/\/([^"]+?)(?:::[^"]*)?"/g)) addReference(graph, file, match[1]);
    }
    return graph;
  },

  /** Every `res://` path the engine would load: scene resources, script loads and bases, main scene and autoloads. */
  async staticChecks(root, files) {
    const issues = [];
    for (const file of files) {
      const text = await readText(join(root, file));
      if (text === null) continue;
      if (/\.(?:tscn|tres)$/i.test(file)) {
        issues.push(...await missingReferences(root, file, text, /\[ext_resource[^\]]*?\bpath="([^"]+)"/g, resPath, 'godot-ext-resource'));
      } else if (/\.gd$/i.test(file)) {
        issues.push(...await missingReferences(root, file, text, /\b(?:preload|load)\(\s*"([^"]+)"\s*\)/g, resPath, 'godot-script-load'));
        issues.push(...await missingReferences(root, file, text, /^extends\s+"([^"]+)"/gm, resPath, 'godot-extends'));
      } else if (basename(file) === 'project.godot') {
        issues.push(...await missingReferences(root, file, text, /^run\/main_scene="([^"]+)"/gm, resPath, 'godot-main-scene'));
        issues.push(...await missingReferences(root, file, text, /^\w+="\*?(res:\/\/[^"]+)"/gm, value => (/\.(?:gd|tscn|cs)$/.test(value) ? resPath(value) : null), 'godot-autoload'));
      }
    }
    return issues;
  }
};
