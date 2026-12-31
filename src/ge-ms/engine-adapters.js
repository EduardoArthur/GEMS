import { existsSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { globToRegExp } from './shared/project-files.js';

/**
 * Engine adapters. What GE-MS does without the engine but differently per engine lives in the engine's
 * folder, `engine-profiles/<id>/adapter.js`, next to its profile and agents. The core asks for the adapter
 * and never compares engine IDs. `id` and `name` are required; every other field is optional:
 *
 *   detect({ rootFiles, exists })   true when a destination root belongs to the engine (rootFiles in lower case)
 *   generatedFolders                globs from the project root for the caches and build output to skip when walking a project
 *   gitignore                       generated-file patterns for a new .gitignore
 *   contentKind(file, read)         'asset' | 'map' | 'animation' | null for engine records; media is detected by extension
 *   references(files, read)         Map(from -> Set(to)) of project references; without it, bindings are `unknown`
 *   staticChecks(root, files, ctx)  issues { file, line?, severity, rule, message } for files the engine would reject
 *   failureSignatures               [class, pattern] pairs for the messages of the engine's own tools
 *   afterCopy({ target, mapping })  an extra step after copying an original; returns a suffix for the result
 *   nativeImport                    { file, task(mapping, staged), script(tasks) } for imports into a native format
 *   register(projectRoot)           registers new resources where the engine keeps a project registry
 *   eventScript(file)               true when a script file is an event handler, counted as one symbol
 *   prepareEnvironment({ projectRoot, environment, setup })
 *                                   writes the project files the recorded commands need and a new project
 *                                   lacks, never changing existing ones; returns { files, summary }, throws
 *                                   when it cannot tell what to write
 *
 * `read(file)` returns the text of a project-relative file ('' when unreadable).
 */
export const profilesDir = fileURLToPath(new URL('./engine-profiles/', import.meta.url));

// Every engine folder with an adapter is a supported engine: adding an engine changes nothing here.
const folders = readdirSync(profilesDir, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(profilesDir, entry.name, 'adapter.js')))
  .map(entry => entry.name)
  .sort();

export const engineAdapters = await Promise.all(folders.map(async folder => {
  const adapter = (await import(pathToFileURL(join(profilesDir, folder, 'adapter.js')).href)).default;
  if (adapter?.id !== folder || !adapter.name) throw new Error(`engine-profiles/${folder}/adapter.js must export an adapter with id "${folder}" and a name.`);
  return adapter;
}));

/** An engine without an adapter: media is content, bindings are unknown, only generic checks run. */
export const genericAdapter = Object.freeze({ id: 'generic', generatedFolders: [], gitignore: null });

const byId = new Map(engineAdapters.map(adapter => [adapter.id, adapter]));

export function engineAdapter(engineId) {
  return byId.get(engineId) ?? genericAdapter;
}

const toolFolders = new Set(['.git', '_ge-ms', '.vs', 'node_modules']);

/**
 * Tells `listFiles` what to skip in a project of this engine: version control and tools anywhere, the engine's
 * generated folders where it writes them, and the output folder. A folder that only looks generated, such as
 * `Saved/` in a Godot project, is walked: the engine would load what it holds.
 */
export function projectSkip(adapter, outputFolder) {
  const generated = (adapter.generatedFolders ?? []).map(globToRegExp);
  return path => toolFolders.has(posix.basename(path)) || path === outputFolder || generated.some(pattern => pattern.test(path));
}

export async function detectEngines({ rootFiles, exists }) {
  const detected = [];
  for (const adapter of engineAdapters) {
    if (adapter.detect && await adapter.detect({ rootFiles, exists })) detected.push(adapter.id);
  }
  return detected;
}
