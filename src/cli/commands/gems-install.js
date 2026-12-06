import { basename, join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import inquirer from 'inquirer';
import { FileManager } from '../../../tools/installer/lib/file-manager.js';
import { ideChoices } from '../../../tools/installer/lib/ide-config.js';
import { detectEngines } from '../../gems/engine-adapters.js';
import { supportedEngines } from '../../gems/engine-profiles.js';
import { GemsInstaller } from '../../gems/installer.js';
import { defaultValidationProfile, validationProfiles } from '../../gems/validation-profiles.js';
import { version } from '../../version.js';

const profileChoices = [
  { value: 'standard', name: 'Standard — focused tests and compact evidence' },
  { value: 'audit', name: 'Audit — retain raw evidence and approved extra measurements' }
];

/** Each engine adapter recognizes its own project markers at the destination root. */
async function findEngines(targetDir, files) {
  const entries = await readdir(targetDir, { withFileTypes: true });
  const rootFiles = entries.filter(entry => entry.isFile()).map(entry => entry.name.toLowerCase());
  return detectEngines({ rootFiles, exists: path => files.exists(join(targetDir, path)) });
}

export async function installGems(options, targetDir = process.cwd(), ask = process.stdin.isTTY && process.stdout.isTTY ? inquirer.prompt : null) {
  const files = new FileManager();
  const configPath = join(targetDir, '_gems', '_config', 'project-config.yaml');
  const installed = await files.exists(configPath);
  if (options.requireExisting && !installed) throw new Error('GEMS is not installed in this project. Run gems install first.');
  const existing = installed ? await files.readYaml(configPath) : null;
  const detected = await findEngines(targetDir, files);
  const interactive = !options.yes && Boolean(ask);
  let targetEngine = options.engine || existing?.target_engine;

  if (!targetEngine && detected.length === 1) targetEngine = detected[0];
  if (!targetEngine && interactive) {
    const choices = supportedEngines
      .filter(({ id }) => detected.length === 0 || detected.includes(id))
      .map(({ id, name }) => ({ name, value: id }));
    ({ targetEngine } = await ask({ type: 'list', name: 'targetEngine', message: 'Destination engine:', choices }));
  }
  if (!targetEngine) {
    throw new Error('Could not determine the destination engine. Run from the destination project root and pass --engine.');
  }
  const engine = supportedEngines.find(({ id }) => id === targetEngine);
  if (!engine) {
    throw new Error(`Unknown destination engine: ${targetEngine}. Pass --engine to choose a supported engine.`);
  }
  if (detected.length > 0 && !detected.includes(targetEngine)) {
    throw new Error(`The destination project matches ${detected.join(', ')}. Run from the matching project root or select its engine.`);
  }

  let configure = !installed;
  if (installed && interactive) {
    const { mode } = await ask({
      type: 'list', name: 'mode', message: 'GEMS is installed. What would you like to do?',
      choices: [
        { value: 'reinstall', name: 'Reinstall with saved settings' },
        { value: 'configure', name: 'Change assistant or validation profile and reinstall' },
        { value: 'cancel', name: 'Cancel' }
      ]
    });
    if (mode === 'cancel') {
      console.log('GEMS installation canceled.');
      return;
    }
    configure = mode === 'configure';
  }

  // No assistant is the default: a fresh installation asks, or takes --ide; a reinstall keeps the saved one.
  let ide = options.ide ?? existing?.settings?.ide;
  if (interactive && (configure || !ide) && !options.ide) {
    ({ ide } = await ask({
      type: 'list',
      name: 'ide',
      message: 'Assistant integration:',
      choices: ideChoices,
      default: ideChoices.some(choice => choice.value === ide) ? ide : undefined
    }));
  }
  if (!ide) {
    throw new Error(`Choose the assistant with --ide (${ideChoices.map(({ value }) => value).join(', ')}); use none to load the agents manually.`);
  }
  const integration = ideChoices.find(({ value }) => value === ide);
  if (!integration) {
    throw new Error(`Unknown assistant integration: ${ide}. Use --ide with one of ${ideChoices.map(({ value }) => value).join(', ')}.`);
  }

  let validationProfile = options.profile ?? existing?.settings?.validation_profile ?? defaultValidationProfile;
  if (interactive && configure && !options.profile) {
    ({ validationProfile } = await ask({
      type: 'list', name: 'validationProfile', message: 'Default validation profile for new migrations:',
      choices: profileChoices,
      default: validationProfiles.includes(validationProfile) ? validationProfile : defaultValidationProfile
    }));
  }
  if (!validationProfiles.includes(validationProfile)) throw new Error('Choose --profile standard or audit.');
  const operation = installed ? 'Reinstall' : 'Install';
  const selection = `${engine.name} · ${integration.name} · ${validationProfile}`;
  if (interactive) {
    const { confirmed } = await ask({
      type: 'confirm', name: 'confirmed', message: `${operation} GEMS with these settings? ${selection}`, default: true
    });
    if (!confirmed) {
      console.log('GEMS installation canceled.');
      return;
    }
  }

  const installer = new GemsInstaller({
    targetDir,
    targetEngine,
    ide,
    validationProfile,
    outputFolder: existing?.settings?.output_folder,
    projectName: existing?.project?.name || basename(targetDir),
    language: existing?.settings?.communication_language || 'en',
    runtimeEntry: fileURLToPath(new URL('../../../bin/gems.js', import.meta.url)),
    installerVersion: version
  });
  await installer.install();
  if (installer.support && installer.support.status !== 'validated') {
    console.log(`${engine.name} support is ${installer.support.status} (${installer.support.level}): ${installer.support.notes ?? ''}`.trim());
  }

  console.log(`GEMS ${version} ${installed ? 'reinstalled' : 'installed'}. ${selection}`);
  if (installed) console.log('The selected validation profile is the default for new migrations.');
  const nextCommand = installed ? '*status' : '*init';
  console.log(ide === 'none'
    ? `Load _gems/core/agents/gems-orchestrator.md in your assistant and type ${nextCommand}.`
    : `Open the destination project in ${integration.name} and type ${nextCommand}.`);
}
