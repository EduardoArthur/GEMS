import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getValidator } from '../../tools/validator/validator.js';

const templates = fileURLToPath(new URL('../../src/ge-ms/modules/migration/templates/', import.meta.url));

test('every JSON template is a valid migration artifact', async () => {
  const validator = await getValidator();
  const files = (await readdir(templates)).filter(name => name.endsWith('.json'));
  assert.ok(files.includes('environment.json'));
  for (const file of files) {
    const { valid, errors } = validator.validate('migration-artifact', JSON.parse(await readFile(join(templates, file), 'utf8')));
    assert.ok(valid, `${file}: ${errors?.join('; ')}`);
  }
});
