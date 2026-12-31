import { access, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import yaml from 'js-yaml';
import { toPosix } from '../../../src/ge-ms/shared/project-files.js';

/** File operations of the installer; every write creates the parent folders it needs. */
export class FileManager {
  async exists(path) {
    return access(path).then(() => true, () => false);
  }

  async ensureDir(path) {
    await mkdir(path, { recursive: true });
  }

  async readFile(path) {
    return readFile(path, 'utf8');
  }

  async writeFile(path, content) {
    await this.ensureDir(dirname(path));
    await writeFile(path, content);
  }

  /** Write a default file only when the path is unused, so a developer's version is never replaced. */
  async writeNewFile(path, content) {
    await this.ensureDir(dirname(path));
    try {
      await writeFile(path, content, { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }

  async readYaml(path) {
    return yaml.load(await this.readFile(path));
  }

  async writeYaml(path, data) {
    await this.writeFile(path, yaml.dump(data, { lineWidth: 120, noRefs: true }));
  }

  async copy(source, target) {
    await this.ensureDir(dirname(target));
    await copyFile(source, target);
  }

  /** Copy the files under `source` that `include` accepts; returns their paths relative to it. */
  async copyDir(source, target, include = () => true) {
    const copied = [];
    for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath ?? entry.path, entry.name);
      const name = toPosix(relative(source, path));
      if (!entry.isFile() || !include(name)) continue;
      await this.copy(path, join(target, name));
      copied.push(name);
    }
    return copied;
  }
}
