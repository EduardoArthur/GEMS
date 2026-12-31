import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

/** File helpers shared by the core and the engine adapters. */

export const toPosix = path => path.split(sep).join('/');

export const sha256 = data => createHash('sha256').update(data).digest('hex');

/** SHA-256 of a file, streamed: game assets can be too large to load at once. */
export async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** True when `path` is `root` or below it. */
export function inside(root, path) {
  const difference = relative(root, path);
  return difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference);
}

export const exists = path => stat(path).then(() => true, () => false);

export const readText = path => readFile(path, 'utf8').catch(() => null);

export function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** Root-relative paths under `directory` whose name passes `filter`, without the root-relative paths `skip` rejects and unreadable folders. */
export async function listFiles(root, directory, filter = () => true, skip = () => false) {
  const files = [];
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, entry.name);
      const name = toPosix(relative(root, path));
      if (skip(name)) continue;
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && filter(entry.name)) files.push(name);
    }
  }
  await visit(directory);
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
