import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** Run a test in its own temporary directory and remove it afterwards. */
export async function withSandbox(run, label = 'ge-ms') {
  const path = await mkdtemp(join(tmpdir(), `${label}-`));
  try {
    return await run({ path });
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}

/** Write a small project: an object of relative paths and file contents. */
export async function writeFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}
