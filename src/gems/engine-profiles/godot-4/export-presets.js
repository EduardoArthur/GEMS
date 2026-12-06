import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Godot exports by the name of a preset saved in `export_presets.cfg`, a file the editor writes only when a
 * preset is added in Project > Export, so a new project has none. Before the environment check runs its
 * preflights, GEMS adds each preset the recorded export commands name and the file lacks, with the export
 * platform of the setup and Godot's defaults for everything else. Existing presets are never changed. The
 * preflight export of the empty project then confirms the preset and the installed export templates.
 */
export const presetsFile = 'export_presets.cfg';

const exportFlag = /^--export-(?:release|debug|pack)$/;

/** Export platform names of Godot 4. Linux was "Linux/X11" before 4.3. */
const platforms = [
  { pattern: /windows/i, name: () => 'Windows Desktop' },
  { pattern: /linux|x11/i, name: minor => (minor !== null && minor < 3 ? 'Linux/X11' : 'Linux') },
  { pattern: /mac ?os|os ?x|\bmac\b/i, name: () => 'macOS' },
  { pattern: /\bweb\b|html5?|browser/i, name: () => 'Web' },
  { pattern: /android/i, name: () => 'Android' },
  { pattern: /\bios\b|iphone|ipad/i, name: () => 'iOS' }
];
const platformNames = ['Windows Desktop', 'Linux', 'Linux/X11', 'macOS', 'Web', 'Android', 'iOS'];

/** Preset names given to Godot's export flags in the environment record's commands. */
export function exportPresetNames(environment) {
  const names = new Set();
  for (const entry of [...(environment?.tools ?? []), ...(environment?.checks ?? [])]) {
    const command = entry.command ?? [];
    command.forEach((argument, index) => {
      if (exportFlag.test(argument) && command[index + 1]) names.add(command[index + 1]);
    });
  }
  return [...names];
}

/**
 * The export platform of a preset, for the setup's Godot version: from the preset's name when it names a
 * platform, otherwise from the setup platform.
 */
function platformOf(name, setup) {
  const named = platformNames.some(platform => platform.toLowerCase() === name.toLowerCase());
  const minor = /^4\.(\d+)/.exec(setup?.target_version ?? '')?.[1];
  const match = platforms.find(platform => platform.pattern.test(named ? name : setup?.platform ?? ''));
  if (match) return match.name(minor === undefined ? null : Number(minor));
  throw new Error(`Cannot tell the Godot export platform of the preset "${name}" from the setup platform "${setup?.platform ?? 'unknown'}". Name the preset after the platform (${platformNames.join(', ')}) in migration-environment.json, then run gems env check again.`);
}

const quote = value => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function presetSection(index, name, platform, runnable) {
  return [
    `[preset.${index}]`, '',
    `name=${quote(name)}`,
    `platform=${quote(platform)}`,
    `runnable=${runnable}`,
    'dedicated_server=false',
    'custom_features=""',
    'export_filter="all_resources"',
    'include_filter=""',
    'exclude_filter=""',
    'export_path=""',
    'encryption_include_filters=""',
    'encryption_exclude_filters=""',
    'encrypt_pck=false',
    'encrypt_directory=false', '',
    // Godot reads no section without keys; the custom templates of every platform default to empty.
    `[preset.${index}.options]`, '',
    'custom_template/debug=""',
    'custom_template/release=""', ''
  ].join('\n');
}

const unquote = value => value.replace(/\\(.)/g, '$1');

/** Add the presets the export commands need to `export_presets.cfg`. */
export async function prepareExportPresets({ projectRoot, environment, setup }) {
  const names = exportPresetNames(environment);
  if (!names.length) return { files: [], summary: [] };
  const path = join(projectRoot, presetsFile);
  const raw = await readFile(path, 'utf8').catch(() => '');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const current = raw.replace(/\r\n/g, '\n');
  const existing = new Set([...current.matchAll(/^name="((?:[^"\\]|\\.)*)"/gm)].map(match => unquote(match[1])));
  const missing = names.filter(name => !existing.has(name));
  if (!missing.length) return { files: [], summary: [] };

  const used = new Set([...current.matchAll(/^platform="((?:[^"\\]|\\.)*)"/gm)].map(match => unquote(match[1])));
  let index = Math.max(-1, ...[...current.matchAll(/^\[preset\.(\d+)\]/gm)].map(match => Number(match[1]))) + 1;
  const sections = [];
  const summary = [];
  for (const name of missing) {
    const platform = platformOf(name, setup);
    // Godot runs one preset per platform from the editor; keep the one already marked.
    sections.push(presetSection(index, name, platform, !used.has(platform)));
    summary.push(`Added the export preset "${name}" for ${platform} to ${presetsFile}.`);
    used.add(platform);
    index += 1;
  }
  // The existing text is kept byte for byte, line endings included.
  const prefix = raw.trim() ? `${raw.trimEnd()}${eol}${eol}` : '';
  await writeFile(path, `${prefix}${sections.join('\n').replace(/\n/g, eol)}`);
  return { files: [presetsFile], summary };
}
