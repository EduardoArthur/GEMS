import gamemaker from './engine-profiles/gamemaker-2026/adapter.js';
import godot from './engine-profiles/godot-4/adapter.js';
import unity from './engine-profiles/unity-6/adapter.js';
import unreal from './engine-profiles/unreal-5/adapter.js';

/**
 * Engine adapters. What GEMS does without the engine but differently per engine lives in the engine's
 * folder, `engine-profiles/<id>/adapter.js`, next to its profile and agents. The core asks for the adapter
 * and never compares engine IDs. Every field but `id` is optional:
 *
 *   detect({ rootFiles, exists })   true when a destination root belongs to the engine (rootFiles in lower case)
 *   generatedFolders                caches and build output to skip when walking a project
 *   gitignore                       generated-file patterns for a new .gitignore
 *   contentKind(file, read)         'asset' | 'map' | 'animation' | null for engine records; media is detected by extension
 *   references(files, read)         Map(from -> Set(to)) of project references; without it, bindings are `unknown`
 *   staticChecks(root, files, ctx)  issues { file, line?, severity, rule, message } for files the engine would reject
 *   afterCopy({ target, mapping })  an extra step after copying an original; returns a suffix for the result
 *   nativeImport                    { file, task(mapping, staged), script(tasks) } for imports into a native format
 *   register(projectRoot)           registers new resources where the engine keeps a project registry
 *   eventScript(file)               true when a script file is an event handler, counted as one symbol
 *
 * `read(file)` returns the text of a project-relative file ('' when unreadable).
 */
export const engineAdapters = [unreal, godot, unity, gamemaker];

/** An engine without an adapter: media is content, bindings are unknown, only generic checks run. */
export const genericAdapter = Object.freeze({ id: 'generic', generatedFolders: [], gitignore: null });

const byId = new Map(engineAdapters.map(adapter => [adapter.id, adapter]));

export function engineAdapter(engineId) {
  return byId.get(engineId) ?? genericAdapter;
}

/** Folders skipped when walking any project: version control, GEMS itself and every engine's generated folders. */
export const projectSkip = new Set(['.git', '_gems', '.vs', 'node_modules', ...engineAdapters.flatMap(adapter => adapter.generatedFolders ?? [])]);

/** Engines whose markers are at a destination root. */
export async function detectEngines({ rootFiles, exists }) {
  const detected = [];
  for (const adapter of engineAdapters) {
    if (adapter.detect && await adapter.detect({ rootFiles, exists })) detected.push(adapter.id);
  }
  return detected;
}
