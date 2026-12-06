import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { engineAdapter, projectSkip } from './engine-adapters.js';
import { isScript, languageOf } from './languages.js';
import { toPosix } from './project-files.js';

/**
 * Symbol coverage: every source function or event should have a destination counterpart annotated with
 * `src: <source file>[:<symbol>]`. A port written from memory of the genre leaves source symbols uncovered.
 */
export const coverageReportFile = 'coverage-report.json';
const keywords = new Set(['if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'return', 'new', 'lock', 'sizeof', 'typeof', 'nameof']);

/** Declared functions of a script, by its language (languages.js); headers and unknown languages have none. */
function symbolsOf(file, text, adapter) {
  const language = adapter.languageOf?.(file) ?? languageOf(file);
  if (!language) return [];
  // An event handler file (GameMaker) is one symbol, whatever it declares.
  if (adapter.eventScript?.(file)) return [null];
  const names = new Set();
  for (const match of text.matchAll(language.declaration)) {
    const name = match.slice(1).filter(Boolean).join('::');
    if (!keywords.has(match[match.length - 1])) names.add(name);
  }
  return names.size ? [...names] : [null];
}

/** Functions and events of the source scripts; a file without declarations counts as one symbol. */
/** `engine` is an engine ID or an adapter, such as one built from a source description. */
export async function sourceSymbols(sourceRoot, scripts, engine) {
  const adapter = engine && typeof engine === 'object' ? engine : engineAdapter(engine);
  const symbols = [];
  for (const file of scripts) {
    const text = await readFile(join(sourceRoot, file), 'utf8').catch(() => '');
    for (const symbol of symbolsOf(file, text, adapter)) symbols.push({ file, symbol });
  }
  return symbols;
}

/** `src:` annotations in destination code, by source file. An annotation without a symbol covers the whole file. */
export async function destinationAnnotations(projectRoot, outputFolder) {
  const annotations = new Map();
  const exclude = new Set([...projectSkip, outputFolder.split('/')[0]]);
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (exclude.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
        continue;
      }
      if (!isScript(entry.name)) continue;
      const text = await readFile(path, 'utf8').catch(() => '');
      for (const match of text.matchAll(/\bsrc:\s*([^\s:,;()]+\.[A-Za-z0-9]+)(?::([A-Za-z_~][\w:]*))?/g)) {
        if (!annotations.has(match[1])) annotations.set(match[1], { symbols: new Set(), files: new Set() });
        const entryFor = annotations.get(match[1]);
        entryFor.symbols.add(match[2] ?? '');
        entryFor.files.add(toPosix(relative(projectRoot, path)));
      }
    }
  }
  await visit(projectRoot);
  return annotations;
}

/** The report without the uncovered list, for state and history records. */
export function coverageSummary(report) {
  return Object.fromEntries(Object.entries(report).filter(([key]) => key !== 'uncovered'));
}

export function coverageReport(symbols, annotations) {
  const covered = [];
  const uncovered = [];
  for (const item of symbols) {
    const annotated = annotations.get(item.file);
    const hit = annotated && (annotated.symbols.has('') || (item.symbol && annotated.symbols.has(item.symbol)));
    (hit ? covered : uncovered).push(item.symbol ? `${item.file}:${item.symbol}` : item.file);
  }
  return {
    source_symbols: symbols.length,
    covered: covered.length,
    ratio: symbols.length ? covered.length / symbols.length : null,
    annotated_destination_files: new Set([...annotations.values()].flatMap(item => [...item.files])).size,
    uncovered: uncovered.slice(0, 20)
  };
}
