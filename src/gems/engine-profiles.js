import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileManager } from '../../tools/installer/lib/file-manager.js';
import { getValidator } from '../../tools/validator/validator.js';
import { engineAdapters } from './engine-adapters.js';

/** The supported engines are the engine folders with an adapter (engine-adapters.js). */
export const supportedEngines = engineAdapters.map(({ id, name }) => ({ id, name }));

const profilesDir = fileURLToPath(new URL('./engine-profiles/', import.meta.url));

export class EngineProfileManager {
  constructor() {
    this.files = new FileManager();
    this.cache = new Map();
  }

  async load(engineId) {
    if (this.cache.has(engineId)) return this.cache.get(engineId);
    if (!supportedEngines.some(({ id }) => id === engineId)) {
      throw new Error(`Engine profile not found for "${engineId}".`);
    }

    const profile = await this.files.readYaml(join(profilesDir, engineId, 'engine-profile.yaml'));
    const validator = await getValidator();
    const result = validator.validate('engine-profile', profile);
    if (!result.valid || profile.engine.id !== engineId) {
      const errors = result.valid ? `Expected engine.id to be ${engineId}.` : result.errors.join('\n');
      throw new Error(`Invalid engine profile for "${engineId}":\n${errors}`);
    }

    this.cache.set(engineId, profile);
    return profile;
  }
}
