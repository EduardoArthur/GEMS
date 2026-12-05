import { readdir, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentCompiler } from '../../tools/installer/lib/agent-compiler.js';
import { installIdeConfig } from '../../tools/installer/lib/ide-config.js';
import { FileManager } from '../../tools/installer/lib/file-manager.js';
import { GitignoreGenerator } from '../../tools/installer/lib/gitignore-generator.js';
import { ModuleManager } from '../../tools/installer/lib/module-manager.js';
import { destinationMedia } from './content.js';
import { engineAdapter } from './engine-adapters.js';
import { EngineProfileManager, supportedEngines } from './engine-profiles.js';
import { MigrationState } from './migration-state.js';
import { separateEnvironment, separatedExecution } from './technical-checks.js';

const sourceDir = fileURLToPath(new URL('./', import.meta.url));
const installFolder = '_gems';
const modules = ['core', 'migration'];

async function resolveOutputFolder(targetDir, outputFolder) {
  const root = await realpath(targetDir);
  const directory = resolve(root, outputFolder);
  const relativePath = relative(root, directory);
  const escapes = path => isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`);
  if (!relativePath || escapes(relativePath)) throw new Error('The output folder must be inside the destination project.');
  let ancestor = directory;
  for (;;) {
    try {
      const actual = await realpath(ancestor);
      const resolvedPath = relative(root, resolve(actual, relative(ancestor, directory)));
      if (!resolvedPath || escapes(resolvedPath)) throw new Error('The output folder must resolve inside the destination project.');
      return relativePath.split(sep).join('/');
    } catch (error) {
      if (error.code !== 'ENOENT' || ancestor === root) throw error;
      ancestor = dirname(ancestor);
    }
  }
}

export class GemsInstaller {
  constructor(options) {
    this.config = options;
    this.targetDir = options.targetDir;
    this.installDir = join(this.targetDir, installFolder);
    this.outputFolder = options.outputFolder || '_gems-output';
    this.files = new FileManager();
    this.moduleManager = new ModuleManager(sourceDir);
    this.agentCompiler = new AgentCompiler({
      additionalInstructions: [
        '## Asking for User Input',
        '',
        '- For plan review and approval, put the plan and the response options in a normal chat reply. End the turn after the request and wait for a new developer message. Keep this decision in chat even when the session offers a selectable dialog.',
        '- For short choices, use the assistant\'s question tool only when it waits for the user response; otherwise ask in chat so the question remains visible across turns. The project instructions name the tool when the assistant has one.',
        '- Offer two or three distinct options with short labels and explain their consequences when needed. Use a numbered list in chat when a blocking tool is unavailable. Ask for free text when the answer is open-ended.',
        '- Approval requires an explicit answer. A suggested option, a tool acknowledgment, a timeout, or a dismissed question leaves approval pending. Pause all dependent steps until the developer replies.',
        '- If you are a delegated specialist, send the question and available options to the Orchestrator so it can ask in the main session.',
        '',
        ''
      ].join('\n')
    });
  }

  async install() {
    this.outputFolder = await resolveOutputFolder(this.targetDir, this.outputFolder);
    await this.files.ensureDir(join(this.targetDir, this.outputFolder));
    await this.files.ensureDir(join(this.installDir, '_config'));
    const previous = await this.previousArtifacts();

    for (const moduleName of modules) {
      await this.moduleManager.installModule(moduleName, join(this.installDir, moduleName), path => this.distributes(path));
    }
    const engineSpecialists = await this.installEngineProfiles();
    await this.installEngineSpecialists(engineSpecialists);
    for (const moduleName of modules) {
      await this.agentCompiler.compileAll(join(this.installDir, moduleName, 'agents'));
    }
    await this.writeProjectConfig(engineSpecialists);

    const gitignore = GitignoreGenerator.generate(engineAdapter(this.config.targetEngine).gitignore, {
      outputFolder: this.outputFolder
    });
    await this.files.writeNewFile(join(this.targetDir, '.gitignore'), gitignore);
    // Media present before the migration starts is the template's, not new content made by the agents.
    const baseline = await destinationMedia(this.targetDir, this.outputFolder);
    await new MigrationState(this.targetDir).initialize({ destination_baseline: baseline });

    const artifacts = await this.listArtifacts(engineSpecialists);
    const ideArtifacts = await installIdeConfig(
      this.files, this.targetDir, this.config.ide,
      join(sourceDir, 'ide-configs', 'instructions.md'),
      artifacts.filter(file => file.endsWith('.agent.yaml'))
    );
    const distributed = [...artifacts, ...ideArtifacts].sort();
    await this.removeStale(previous, distributed);
    await this.writeManifest(distributed);
  }

  /**
   * Module files for this destination. The installation knows the destination engine, not yet the source:
   * route recipes are installed only into the destination (`<source>-to-<destination>.md`), the destination's
   * knowledge pack in full, and every other engine's project format, which the Source Analyst reads for
   * whichever engine the setup names as the source.
   */
  distributes(path) {
    const recipe = /^recipes\/.+-to-(.+)\.md$/.exec(path);
    if (recipe) return recipe[1] === this.config.targetEngine;
    const knowledge = /^knowledge\/([^/]+)\/(.+)$/.exec(path);
    if (knowledge) return knowledge[1] === this.config.targetEngine || knowledge[2] === 'project-format.md';
    return true;
  }

  async previousArtifacts() {
    const manifestPath = join(this.installDir, '_config', 'manifest.yaml');
    return await this.files.exists(manifestPath) ? (await this.files.readYaml(manifestPath))?.artifacts ?? [] : [];
  }

  /**
   * On reinstall, delete what the previous installation distributed under `_gems/` and this one no longer does
   * (a recipe for another route, a file renamed in a newer version). Configuration, state, integration files
   * and anything GEMS did not list stay untouched.
   */
  async removeStale(previous, distributed) {
    const keep = new Set(distributed);
    for (const path of previous) {
      if (keep.has(path) || !path.startsWith(`${installFolder}/`) || /^_gems\/_(?:config|state)\//.test(path) || path.includes('..')) continue;
      await rm(join(this.targetDir, path), { force: true });
    }
  }

  async installEngineProfiles() {
    const profiles = new EngineProfileManager();
    const profileDir = join(this.installDir, 'migration', 'engine-profiles');

    for (const { id } of supportedEngines) {
      await this.files.writeYaml(join(profileDir, `${id}.yaml`), await profiles.load(id));
    }
    const profile = await profiles.load(this.config.targetEngine);
    this.support = profile.support ?? null;
    return profile.migration_specialists;
  }

  async installEngineSpecialists(specialists) {
    const source = join(sourceDir, 'engine-profiles', this.config.targetEngine, 'agents');
    const target = join(this.installDir, 'migration', 'agents');
    for (const { id } of specialists) {
      const name = `${id}.agent.yaml`;
      await this.files.copy(join(source, name), join(target, name));
    }
  }

  async writeProjectConfig(engineSpecialists) {
    const configPath = join(this.installDir, '_config', 'project-config.yaml');
    const existing = await this.files.exists(configPath) ? await this.files.readYaml(configPath) : {};
    const { projectName, targetEngine, runtimeEntry, language, ide, validationProfile } = this.config;
    await this.files.writeYaml(configPath, {
      ...existing,
      project: { name: projectName, ...existing?.project },
      target_engine: targetEngine,
      engine_specialists: engineSpecialists,
      execution_policy: separatedExecution,
      environment_policy: separateEnvironment,
      max_replans: existing?.max_replans ?? 2,
      validation_policy: 'incremental',
      smoke_budget: existing?.smoke_budget ?? 3,
      content_policy: 'verified',
      runtime: runtimeEntry ? { entry: runtimeEntry } : existing?.runtime,
      settings: {
        ...existing?.settings,
        output_folder: this.outputFolder,
        communication_language: language || 'en',
        ide,
        validation_profile: validationProfile
      },
      modules: { installed: modules }
    });
  }

  async writeManifest(artifacts) {
    const manifestPath = join(this.installDir, '_config', 'manifest.yaml');
    const existing = await this.files.exists(manifestPath) ? await this.files.readYaml(manifestPath) : null;
    const { installerVersion, projectName, language, targetEngine, ide, validationProfile } = this.config;
    const manifest = {
      gems_version: installerVersion,
      installed_at: existing?.installed_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      installation: {
        method: 'gems install',
        node_version: process.version,
        platform: process.platform,
        arch: process.arch
      },
      modules: { installed: modules, available: modules },
      project: {
        name: projectName || 'My Game Project',
        language: language || 'en',
        output_folder: this.outputFolder,
        target_engine: targetEngine,
        ide,
        validation_profile: validationProfile
      },
      agents: { compiled: true, format: 'markdown' },
      artifacts
    };
    await this.files.writeYaml(manifestPath, manifest);
  }

  async listArtifacts(engineSpecialists) {
    const files = new Set([`${installFolder}/_config/project-config.yaml`]);
    for (const name of modules) {
      const modulePath = `${installFolder}/${name}`;
      const descriptor = await this.moduleManager.getModuleConfig(name);
      files.add(`${modulePath}/module.yaml`);
      for (const entry of descriptor.agents ?? []) {
        const id = typeof entry === 'string' ? entry : entry.id;
        files.add(`${modulePath}/agents/${id}.agent.yaml`);
        files.add(`${modulePath}/agents/${id}.md`);
      }
      for (const entry of descriptor.workflows ?? []) {
        const id = typeof entry === 'string' ? entry : entry.id;
        files.add(`${modulePath}/workflows/${id}/workflow.yaml`);
        files.add(`${modulePath}/workflows/${id}/instructions.md`);
      }
      const templates = join(this.moduleManager.getModulePath(name), 'templates');
      for (const file of await this.files.listFiles(templates)) files.add(`${modulePath}/templates/${file}`);
      for (const folder of ['knowledge', 'recipes']) {
        const root = join(this.moduleManager.getModulePath(name), folder);
        const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
        for (const entry of entries.filter(item => item.isFile())) {
          const path = `${folder}/${relative(root, join(entry.parentPath ?? entry.path, entry.name)).split(sep).join('/')}`;
          if (this.distributes(path)) files.add(`${modulePath}/${path}`);
        }
      }
    }
    for (const { id } of supportedEngines) {
      files.add(`${installFolder}/migration/engine-profiles/${id}.yaml`);
    }
    for (const { id } of engineSpecialists) {
      files.add(`${installFolder}/migration/agents/${id}.agent.yaml`);
      files.add(`${installFolder}/migration/agents/${id}.md`);
    }
    return [...files];
  }
}
