import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FileManager } from '../../tools/installer/lib/file-manager.js';
import { withSandbox, writeFiles } from '../helpers/sandbox.js';

const files = new FileManager();

test('writes text and YAML in folders that do not exist yet and reads them back', async () => {
  await withSandbox(async ({ path }) => {
    const text = join(path, 'deep', 'folder', 'hello.txt');
    assert.equal(await files.exists(text), false);
    await files.writeFile(text, 'olá mundo 🌎');
    assert.equal(await files.exists(text), true);
    assert.equal(await files.readFile(text), 'olá mundo 🌎');
    const data = { name: 'test', modules: ['a', 'b'], nested: { key: 'value' } };
    await files.writeYaml(join(path, 'data.yaml'), data);
    assert.deepEqual(await files.readYaml(join(path, 'data.yaml')), data);
    await files.writeNewFile(text, 'replaced');
    assert.equal(await files.readFile(text), 'olá mundo 🌎');
  }, 'ge-ms-files');
});

test('copies the accepted files of a folder and reports what it copied', async () => {
  await withSandbox(async ({ path }) => {
    await writeFiles(join(path, 'source'), { 'a.txt': 'A', 'sub/b.txt': 'B', 'sub/skip.md': 'no' });
    const copied = await files.copyDir(join(path, 'source'), join(path, 'target'), name => !name.endsWith('.md'));
    assert.deepEqual(copied.sort(), ['a.txt', 'sub/b.txt']);
    assert.equal(await files.readFile(join(path, 'target', 'sub', 'b.txt')), 'B');
    assert.deepEqual(await readdir(join(path, 'target', 'sub')), ['b.txt']);
    await assert.rejects(files.copyDir(join(path, 'missing'), join(path, 'target')), /ENOENT/);
  }, 'ge-ms-copy');
});
