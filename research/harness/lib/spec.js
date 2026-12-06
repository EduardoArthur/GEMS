import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const harnessRepository = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const runtimes = ['codex', 'claude', 'scripted'];
export const scriptedScenarios = ['happy', 'env-failure', 'broken-reference', 'substituted-asset'];

const defaultIde = { codex: 'codex', claude: 'claude-code', scripted: 'none' };
const defaultCommand = { codex: 'codex', claude: 'claude', scripted: null };

export const defaultSourceExclude = [
  '.git', '.godot', '.import', 'Library', 'Temp', 'Logs', 'obj', 'Intermediate', 'Saved', 'DerivedDataCache'
];

export const defaultMediaExtensions = [
  '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.tga', '.webp', '.svg', '.psd', '.exr', '.hdr',
  '.wav', '.ogg', '.mp3', '.flac', '.aif', '.aiff',
  '.ttf', '.otf', '.fnt',
  '.fbx', '.obj', '.gltf', '.glb', '.blend',
  '.mp4', '.webm', '.ogv'
];

const isText = value => typeof value === 'string' && value.trim().length > 0;
const positive = value => Number.isFinite(value) && value > 0;

/**
 * Load an experiment specification. Relative paths resolve from the specification's folder.
 * The digest identifies the exact specification used by every run.
 */
export async function loadSpec(file) {
  const path = resolve(file);
  const raw = await readFile(path, 'utf8');
  let spec;
  try {
    spec = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in ${file}: ${error.message}`);
  }
  const base = dirname(path);
  const at = value => (isText(value) ? resolve(base, value) : null);
  const errors = [];
  const need = (condition, message) => {
    if (!condition) errors.push(message);
  };

  need(/^[a-z0-9][a-z0-9._-]*$/i.test(spec.id ?? ''), 'id: use letters, digits, dot, dash or underscore');
  need(isText(spec.source?.path), 'source.path is required');
  need(isText(spec.source?.engine) && isText(spec.source?.version), 'source.engine and source.version are required');
  need(isText(spec.target?.engine) && isText(spec.target?.version), 'target.engine and target.version are required');
  need(isText(spec.target?.platform), 'target.platform is required');
  need(runtimes.includes(spec.agent?.runtime), `agent.runtime must be one of ${runtimes.join(', ')}`);
  need(Boolean(spec.gems?.ref) !== Boolean(spec.gems?.path), 'gems: give exactly one of ref (git revision) or path (local checkout)');
  if (spec.agent?.runtime === 'scripted') {
    need(scriptedScenarios.includes(spec.scripted?.scenario ?? 'happy'), `scripted.scenario must be one of ${scriptedScenarios.join(', ')}`);
  }
  const repetitions = spec.repetitions ?? 1;
  need(Number.isInteger(repetitions) && repetitions > 0, 'repetitions must be a positive integer');
  for (const key of ['maxTurns', 'maxMinutes', 'turnTimeoutMinutes', 'maxTotalTokens']) {
    const value = spec.budget?.[key];
    need(value === undefined || value === null || positive(value), `budget.${key} must be positive`);
  }
  if (spec.oracle !== undefined && spec.oracle !== null) {
    need(isText(spec.oracle.source_trace) && isText(spec.oracle.target_trace), 'oracle.source_trace and oracle.target_trace are required');
    need(spec.oracle.command === undefined || (Array.isArray(spec.oracle.command) && spec.oracle.command.length > 0 && spec.oracle.command.every(isText)),
      'oracle.command must be a non-empty array of strings');
    need(spec.oracle.config === undefined || isText(spec.oracle.config) || (typeof spec.oracle.config === 'object' && spec.oracle.config !== null),
      'oracle.config must be a file path or an object');
    need(spec.oracle.timeoutMinutes === undefined || positive(spec.oracle.timeoutMinutes), 'oracle.timeoutMinutes must be positive');
  }
  if (errors.length) throw new Error(`Invalid experiment ${file}:\n- ${errors.join('\n- ')}`);

  const runtime = spec.agent.runtime;
  return {
    file: path,
    digest: createHash('sha256').update(raw).digest('hex'),
    id: spec.id,
    label: spec.label ?? spec.id,
    description: spec.description ?? null,
    repetitions,
    outputDir: at(spec.outputDir) ?? resolve(base, 'runs'),
    game: spec.game ?? null,
    gems: {
      repository: at(spec.gems.repository) ?? harnessRepository,
      ref: spec.gems.ref ?? null,
      path: at(spec.gems.path)
    },
    source: {
      path: at(spec.source.path),
      engine: spec.source.engine,
      version: spec.source.version,
      copy: spec.source.copy !== false,
      exclude: spec.source.exclude ?? defaultSourceExclude
    },
    target: {
      engine: spec.target.engine,
      version: spec.target.version,
      platform: spec.target.platform,
      template: at(spec.target.template)
    },
    agent: {
      runtime,
      command: spec.agent.command ?? defaultCommand[runtime],
      model: spec.agent.model ?? null,
      effort: spec.agent.effort ?? null,
      sandbox: spec.agent.sandbox ?? (runtime === 'codex' ? 'workspace-write' : null),
      permissionMode: spec.agent.permissionMode ?? null,
      config: spec.agent.config ?? {},
      extraArgs: spec.agent.extraArgs ?? [],
      codexHome: at(spec.agent.codexHome) ?? null,
      claudeHome: at(spec.agent.claudeHome) ?? null
    },
    install: {
      ide: spec.install?.ide ?? defaultIde[runtime],
      profile: spec.install?.profile ?? 'standard',
      communicationLanguage: spec.install?.communicationLanguage ?? null
    },
    policy: {
      language: spec.policy?.language ?? 'pt',
      acceptContentExceptions: spec.policy?.acceptContentExceptions ?? false,
      acceptReplan: spec.policy?.acceptReplan ?? true,
      maxRetryAuthorizations: spec.policy?.maxRetryAuthorizations ?? 1,
      maxStalledTurns: spec.policy?.maxStalledTurns ?? 3
    },
    budget: {
      maxTurns: spec.budget?.maxTurns ?? 60,
      maxMinutes: spec.budget?.maxMinutes ?? 360,
      maxTotalTokens: spec.budget?.maxTotalTokens ?? null,
      turnTimeoutMinutes: spec.budget?.turnTimeoutMinutes ?? 90
    },
    engineProbes: spec.engineProbes ?? [],
    mediaExtensions: (spec.mediaExtensions ?? defaultMediaExtensions).map(ext => ext.toLowerCase()),
    scripted: { scenario: spec.scripted?.scenario ?? 'happy' },
    // The source trace and config resolve from the specification; the target trace from the target folder.
    oracle: spec.oracle
      ? {
        sourceTrace: at(spec.oracle.source_trace),
        targetTrace: spec.oracle.target_trace,
        command: spec.oracle.command ?? null,
        config: isText(spec.oracle.config) ? at(spec.oracle.config) : spec.oracle.config ?? {},
        timeoutMinutes: spec.oracle.timeoutMinutes ?? 10
      }
      : null
  };
}
