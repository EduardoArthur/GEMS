#!/usr/bin/env node
/**
 * run-tests.js
 *
 * Run the `*.test.js` files of the given folders with the Node.js test runner. Node.js 20 does not expand
 * glob patterns and Windows shells do not either, so the npm scripts list the files here instead.
 * Options before or between the folders (for example `--watch`) are passed to `node --test`.
 *
 * Usage:
 *   node scripts/run-tests.js tests/unit tests/integration
 *   node scripts/run-tests.js --watch tests/unit
 */

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const options = args.filter(arg => arg.startsWith('-'));
const files = args.filter(arg => !arg.startsWith('-'))
  .flatMap(folder => readdirSync(folder).filter(name => name.endsWith('.test.js')).sort().map(name => join(folder, name)));

if (!files.length) {
  console.error(`No *.test.js files in ${args.filter(arg => !arg.startsWith('-')).join(', ') || '(no folder given)'}.`);
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...options, ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
