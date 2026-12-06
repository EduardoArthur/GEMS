import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

/** File helpers shared by the core and the engine adapters. */

export const toPosix = path => path.split(sep).join('/');

export async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function readText(path) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

export function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** Project-relative paths under `directory` whose name passes `filter`, skipping the folders in `skip`. */
export async function listFiles(root, directory, filter, skip = new Set()) {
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

/** One error per reference in `text` (captured by `pattern`) that resolves to a missing file. */
export async function missingReferences(root, file, text, pattern, resolvePath, rule) {
  const issues = [];
  for (const match of text.matchAll(pattern)) {
    const target = resolvePath(match[1]);
    if (target && !(await exists(join(root, target)))) {
      issues.push({ file, line: lineOf(text, match.index), severity: 'error', rule, message: `References a missing file: ${match[1]}` });
    }
  }
  return issues;
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function globSource(glob) {
  let source = '';
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index];
    if (char === '*' && glob[index + 1] === '*') {
      const slash = glob[index + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      index += slash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '{' && glob.indexOf('}', index) > index) {
      const end = glob.indexOf('}', index);
      source += `(?:${glob.slice(index + 1, end).split(',').map(globSource).join('|')})`;
      index = end;
    } else {
      source += escapeRegExp(char);
    }
  }
  return source;
}

/** A project-relative glob as a case-insensitive regular expression: `**` crosses folders, `*` and `?` do not, `{a,b}` alternates. */
export function globToRegExp(glob) {
  return new RegExp(`^${globSource(glob)}$`, 'i');
}

/** Add an edge to a reference graph, Map(from -> Set(to)). */
export function addReference(graph, from, to) {
  if (!graph.has(from)) graph.set(from, new Set());
  graph.get(from).add(to);
}
