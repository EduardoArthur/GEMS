#!/usr/bin/env node
/** Validate every agent, workflow and engine profile shipped with GE-MS against its JSON Schema. */
import { fileURLToPath } from 'node:url';
import { getValidator } from '../tools/validator/validator.js';

const root = fileURLToPath(new URL('../src/ge-ms/', import.meta.url));
const definitions = { agent: /\.agent\.yaml$/, workflow: /^workflow\.yaml$/, 'engine-profile': /^engine-profile\.yaml$/ };

const validator = await getValidator();
let total = 0;
let failures = 0;
for (const [schema, pattern] of Object.entries(definitions)) {
  for (const { file, valid, errors } of await validator.validateDirectory(schema, root, pattern)) {
    total++;
    if (valid) continue;
    failures++;
    console.error(`✗ [${schema}] ${file}\n${errors.map(error => `    - ${error}`).join('\n')}`);
  }
}
console.log(`${total - failures} of ${total} file(s) passed validation.`);
if (failures) process.exitCode = 1;
