import { join } from 'node:path';
import { FileManager } from './file-manager.js';

export class ModuleManager {
  constructor(sourceDir) {
    this.sourceDir = sourceDir;
    this.files = new FileManager();
  }

  getModulePath(moduleName) {
    return moduleName === 'core'
      ? join(this.sourceDir, 'core')
      : join(this.sourceDir, 'modules', moduleName);
  }

  async getModuleConfig(moduleName) {
    return this.files.readYaml(join(this.getModulePath(moduleName), 'module.yaml'));
  }

  async installModule(moduleName, targetDir) {
    const sourceDir = this.getModulePath(moduleName);
    await this.files.copy(join(sourceDir, 'module.yaml'), join(targetDir, 'module.yaml'));

    for (const directory of ['agents', 'workflows', 'templates', 'knowledge', 'recipes']) {
      const source = join(sourceDir, directory);
      if (await this.files.exists(source)) {
        await this.files.copyDir(source, join(targetDir, directory));
      }
    }
  }
}
