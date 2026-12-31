import { realpath, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentCompiler } from '../../tools/installer/lib/agent-compiler.js';
import { installIdeConfig } from '../../tools/installer/lib/ide-config.js';
import { FileManager } from '../../tools/installer/lib/file-manager.js';
import { generateGitignore } from '../../tools/installer/lib/gitignore-generator.js';
import { destinationMedia } from './content.js';
import { engineAdapter } from './engine-adapters.js';
import { loadEngineProfile, supportedEngines } from './engine-profiles.js';
import { MigrationState } from './migration-state.js';
import { inside, toPosix } from './project-files.js';

const sourceDir = fileURLToPath(new URL('./', import.meta.url));
const installFolder = '_ge-ms';
/** Installed module folders and where each one comes from. */
const modules = { core: 'core', migration: 'modules/migration' };

const userInputInstructions = `## Asking for User Input

- For plan review and approval, put the plan and the response options in a normal chat reply. End the turn after the request and wait for a new developer message. Keep this decision in chat even when the session offers a selectable dialog.
- For short choices, use the assistant's question tool only when it waits for the user response; otherwise ask in chat so the question remains visible across turns. The project instructions name the tool when the assistant has one.
- Offer two or three distinct options with short labels and explain their consequences when needed. Use a numbered list in chat when a blocking tool is unavailable. Ask for free text when the answer is open-ended.
- Approval requires an explicit answer. A suggested option, a tool acknowledgment, a timeout, or a dismissed question leaves approval pending. Pause all dependent steps until the developer replies.
- If you are a delegated specialist, send the question and available options to the Orchestrator so it can ask in the main session.

`;

/** The output folder relative to the destination, refusing one that leaves it, directly or through a link. */
async function resolveOutputFolder(targetDir, outputFolder) {
  const root = await realpath(targetDir);
  const directory = resolve(root, outputFolder);
  const isChild = path => relative(root, path) !== '' && inside(root, path);
  if (!isChild(directory)) throw new Error('The output folder must be inside the destination project.');
  let ancestor = directory;
  for (;;) {
    try {
      const actual = resolve(await realpath(ancestor), relative(ancestor, directory));
      if (!isChild(actual)) throw new Error('The output folder must resolve inside the destination project.');
      return toPosix(relative(root, directory));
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
    this.configPath = join(this.installDir, '_config', 'project-config.yaml');
    this.manifestPath = join(this.installDir, '_config', 'manifest.yaml');
    this.files = new FileManager();
  }

  async install() {
    this.outputFolder = await resolveOutputFolder(this.targetDir, this.config.outputFolder || '_ge-ms-output');
    await this.files.ensureDir(join(this.targetDir, this.outputFolder));
    const previous = await this.files.exists(this.manifestPath) ? await this.files.readYaml(this.manifestPath) : null;

    const { profile, artifacts } = await this.installDefinitions();
    const agents = artifacts.filter(path => path.endsWith('.agent.yaml'));
    const compiler = new AgentCompiler({ additionalInstructions: userInputInstructions });
    for (const path of agents) {
      const compiled = path.replace(/\.agent\.yaml$/, '.md');
      await compiler.compile(join(this.targetDir, path), join(this.targetDir, compiled));
      artifacts.push(compiled);
    }
    await this.writeProjectConfig(profile.migration_specialists);
    artifacts.push(`${installFolder}/_config/project-config.yaml`);

    await this.files.writeNewFile(join(this.targetDir, '.gitignore'), generateGitignore(engineAdapter(this.config.targetEngine).gitignore, this.outputFolder));
    // Media present before the migration starts is the template's, not new content made by the agents.
    const baseline = await destinationMedia(this.targetDir, this.config.targetEngine, this.outputFolder);
    await new MigrationState(this.targetDir).initialize({ destination_baseline: baseline });

    artifacts.push(...await installIdeConfig(this.files, this.targetDir, this.config.ide, join(sourceDir, 'ide-configs', 'instructions.md'), agents));
    artifacts.sort();
    await this.removeStale(previous?.artifacts ?? [], artifacts);
    await this.writeManifest(previous, artifacts);
    return { support: profile.support };
  }

  /** Copy the modules, every engine's profile and the destination engine's specialists; returns the paths written. */
  async installDefinitions() {
    const artifacts = [];
    for (const [name, folder] of Object.entries(modules)) {
      const copied = await this.files.copyDir(join(sourceDir, folder), join(this.installDir, name), path => this.distributes(path));
      artifacts.push(...copied.map(path => `${installFolder}/${name}/${path}`));
    }
    for (const { id } of supportedEngines) {
      const path = `${installFolder}/migration/engine-profiles/${id}.yaml`;
      await this.files.writeYaml(join(this.targetDir, path), await loadEngineProfile(id));
      artifacts.push(path);
    }
    const profile = await loadEngineProfile(this.config.targetEngine);
    for (const { id } of profile.migration_specialists) {
      const path = `${installFolder}/migration/agents/${id}.agent.yaml`;
      await this.files.copy(join(sourceDir, 'engine-profiles', this.config.targetEngine, 'agents', `${id}.agent.yaml`), join(this.targetDir, path));
      artifacts.push(path);
    }
    return { profile, artifacts };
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

  /**
   * On reinstall, delete what the previous installation distributed under `_ge-ms/` and this one no longer does
   * (a recipe for another route, a file renamed in a newer version). Configuration, state, integration files
   * and anything GE-MS did not list stay untouched.
   */
  async removeStale(previous, distributed) {
    const keep = new Set(distributed);
    for (const path of previous) {
      if (keep.has(path) || !path.startsWith(`${installFolder}/`) || /^_ge-ms\/_(?:config|state)\//.test(path) || path.includes('..')) continue;
      await rm(join(this.targetDir, path), { force: true });
    }
  }

  async writeProjectConfig(engineSpecialists) {
    const existing = await this.files.exists(this.configPath) ? await this.files.readYaml(this.configPath) : null;
    const { projectName, targetEngine, runtimeEntry, language, ide, validationProfile } = this.config;
    await this.files.writeYaml(this.configPath, {
      ...existing,
      project: { name: projectName, ...existing?.project },
      target_engine: targetEngine,
      engine_specialists: engineSpecialists,
      // GE-MS has one behavior for each policy. The experiment harness reads them to tell its builds apart.
      execution_policy: 'separated-roles',
      environment_policy: 'separate',
      validation_policy: 'incremental',
      content_policy: 'verified',
      max_replans: existing?.max_replans ?? 2,
      smoke_budget: existing?.smoke_budget ?? 3,
      runtime: { entry: runtimeEntry },
      settings: {
        ...existing?.settings,
        output_folder: this.outputFolder,
        communication_language: language,
        ide,
        validation_profile: validationProfile
      },
      modules: { installed: Object.keys(modules) }
    });
  }

  async writeManifest(previous, artifacts) {
    const { installerVersion, projectName, language, targetEngine, ide, validationProfile } = this.config;
    const now = new Date().toISOString();
    await this.files.writeYaml(this.manifestPath, {
      ge_ms_version: installerVersion,
      installed_at: previous?.installed_at ?? now,
      updated_at: now,
      installation: {
        method: 'ge-ms install',
        node_version: process.version,
        platform: process.platform,
        arch: process.arch
      },
      modules: { installed: Object.keys(modules) },
      project: {
        name: projectName,
        language,
        output_folder: this.outputFolder,
        target_engine: targetEngine,
        ide,
        validation_profile: validationProfile
      },
      artifacts
    });
  }
}
