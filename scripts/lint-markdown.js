#!/usr/bin/env node
/** Check the Markdown that agents and readers load: empty files fail, headings and leftover TODO placeholders warn. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles } from '../src/ge-ms/shared/project-files.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = (await Promise.all(['src', 'docs'].map(folder => listFiles(root, join(root, folder), name => name.endsWith('.md'))))).flat();

let errors = 0;
let warnings = 0;
for (const file of files) {
  const text = await readFile(join(root, file), 'utf8');
  if (!text.trim()) {
    console.error(`✗ ${file}: the file is empty`);
    errors++;
    continue;
  }
  const headings = text.split('\n').filter(line => /^#\s+\S/.test(line)).length;
  const placeholders = text.match(/\{\{?\s*TODO\s*\}?\}/gi) ?? [];
  for (const problem of [headings !== 1 && `expected one H1 heading, found ${headings}`, placeholders.length && `unresolved placeholders: ${placeholders.join(', ')}`]) {
    if (!problem) continue;
    console.warn(`⚠ ${file}: ${problem}`);
    warnings++;
  }
}
console.log(`Scanned ${files.length} Markdown files. ${errors} error(s), ${warnings} warning(s).`);
if (errors) process.exitCode = 1;
