#!/usr/bin/env node
/**
 * Run the `*.test.js` files of the given folders with the Node.js test runner. Node.js 20 does not expand
 * glob patterns and Windows shells do not either, so the npm scripts list the files here instead.
 * Options such as `--watch` are passed on to `node --test`.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const options = args.filter(arg => arg.startsWith('-'));
const folders = args.filter(arg => !arg.startsWith('-'));
const files = folders.flatMap(folder => readdirSync(folder).filter(name => name.endsWith('.test.js')).sort().map(name => join(folder, name)));

if (!files.length) {
  console.error(`No *.test.js files in ${folders.join(', ') || '(no folder given)'}.`);
  process.exit(1);
}
process.exit(spawnSync(process.execPath, ['--test', ...options, ...files], { stdio: 'inherit' }).status ?? 1);
