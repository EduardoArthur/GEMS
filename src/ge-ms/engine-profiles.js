import { join } from 'node:path';
import { FileManager } from '../../tools/installer/lib/file-manager.js';
import { getValidator } from '../../tools/validator/validator.js';
import { engineAdapters, profilesDir } from './engine-adapters.js';

export const supportedEngines = engineAdapters.map(({ id, name }) => ({ id, name }));

/** An engine's guidance and specialists for the agents, refused when it does not match its schema or folder. */
export async function loadEngineProfile(engineId) {
  const profile = await new FileManager().readYaml(join(profilesDir, engineId, 'engine-profile.yaml'));
  const { errors } = (await getValidator()).validate('engine-profile', profile);
  if (profile?.engine?.id !== engineId) errors.push(`Expected engine.id to be ${engineId}.`);
  if (errors.length) throw new Error(`Invalid engine profile for "${engineId}":\n${errors.join('\n')}`);
  return profile;
}
