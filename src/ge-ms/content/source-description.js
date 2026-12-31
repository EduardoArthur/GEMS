import { posix } from 'node:path';
import { extensionOf, languages } from './languages.js';
import { addReference, globToRegExp } from '../shared/project-files.js';

/**
 * A source engine GE-MS has no adapter for is described once, as data, in the output folder: which files are
 * scripts and in which language, which are maps and animations, and how files reference each other. The
 * Source Analyst writes it from the source files and the developer approves it with the diagnosis; from it
 * GE-MS builds an adapter with the same interface as the engine adapters, so the inventory, the use of each
 * original and the symbol coverage stay deterministic for that source.
 */
export const sourceDescriptionFile = 'source-description.json';

function compile(text, flags, where) {
  try {
    return new RegExp(text, flags);
  } catch (error) {
    throw new Error(`${sourceDescriptionFile}: ${where} is not a valid regular expression (${error.message}).`);
  }
}

/**
 * The file a captured path names. `root`: from the source root; `file`: from the referencing file's folder;
 * a list of folders: from the first folder that holds the file, as a classpath or a search path resolves it.
 */
function resolve(base, file, captured, present) {
  if (base === 'file') return posix.join(posix.dirname(file), captured);
  const path = posix.normalize(captured.replace(/^\/+/, ''));
  if (!Array.isArray(base)) return path;
  const candidates = base.map(folder => posix.join(folder, path));
  return candidates.find(candidate => present.has(candidate)) ?? candidates[0];
}

/** The adapter a source description stands for. Throws with the field to fix when the description is unusable. */
export function describedAdapter(description) {
  const scriptLanguages = description.languages.map((entry, index) => {
    if (entry.language) {
      const known = languages.find(language => language.id === entry.language);
      if (!known) {
        throw new Error(`${sourceDescriptionFile}: languages[${index}] names unknown language "${entry.language}". Use one of ${languages.map(language => language.id).join(', ')}, or give a declaration pattern.`);
      }
      return { extensions: entry.extensions.map(item => item.toLowerCase()), declaration: known.declaration };
    }
    const declaration = compile(entry.declaration, 'gm', `languages[${index}].declaration`);
    if (new RegExp(`${declaration.source}|`).exec('').length < 2) {
      throw new Error(`${sourceDescriptionFile}: languages[${index}].declaration needs a capture group for the function name.`);
    }
    return { extensions: entry.extensions.map(item => item.toLowerCase()), declaration };
  });
  const content = description.content.map(entry => ({ matches: globToRegExp(entry.pattern), kind: entry.kind }));
  const references = description.references.map((entry, index) => {
    const pattern = compile(entry.pattern, 'g', `references[${index}].pattern`);
    if (new RegExp(`${pattern.source}|`).exec('').length < 2) {
      throw new Error(`${sourceDescriptionFile}: references[${index}].pattern needs a capture group for the referenced path.`);
    }
    const base = entry.base ?? 'root';
    if (Array.isArray(base)) {
      const outside = base.find(folder => posix.isAbsolute(folder) || /^[A-Za-z]:/.test(folder) || posix.normalize(folder).startsWith('..'));
      if (outside !== undefined) {
        throw new Error(`${sourceDescriptionFile}: references[${index}].base folder "${outside}" must be relative to the source root.`);
      }
    }
    return { files: globToRegExp(entry.files), pattern, base };
  });

  return {
    id: description.engine,
    name: description.engine,
    described: true,
    // The description names folders, wherever they are in the source.
    generatedFolders: (description.generated ?? []).map(folder => `**/${folder}`),

    languageOf(file) {
      const extension = extensionOf(file);
      return scriptLanguages.find(language => language.extensions.includes(extension)) ?? null;
    },

    async contentKind(file) {
      return content.find(entry => entry.matches.test(file))?.kind ?? null;
    },

    async references(files, read) {
      const graph = new Map();
      const present = new Set(files);
      for (const rule of references) {
        for (const file of files.filter(item => rule.files.test(item))) {
          for (const match of (await read(file)).matchAll(rule.pattern)) {
            const captured = match.slice(1).find(Boolean);
            if (!captured) continue;
            const target = resolve(rule.base, file, captured, present);
            if (!target.startsWith('..')) addReference(graph, file, target);
          }
        }
      }
      return graph;
    }
  };
}
