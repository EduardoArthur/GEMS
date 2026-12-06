import { randomUUID } from 'node:crypto';
import { link, mkdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

export async function recordDirectory(root, name, create = false) {
  const directory = join(root, name);
  if (create) {
    try {
      await mkdir(directory);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const actual = await realpath(directory);
  const path = relative(root, actual);
  if (path !== name || isAbsolute(path) || path.includes(sep)) {
    throw new Error(`The ${name} directory must be directly inside the migration output folder.`);
  }
  return actual;
}

export async function publishRecord(directory, filename, record) {
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  const destination = join(directory, filename);
  try {
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
    await link(temporary, destination);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
