import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { engineAdapter } from './engine-adapters.js';
import { executeTechnicalCheck } from './technical-checks.js';
import { outputLines } from './failure-classes.js';

/**
 * The environment record says how this machine builds and tests the destination: tool executables and
 * the exact build, test and preflight commands. Plans reference its checks by ID, so correcting a path or
 * an interpreter changes this record, which needs a new environment check and validation approval but no
 * new plan revision.
 */
export const environmentDirectory = 'environment-checks';
const windows = process.platform === 'win32';

export async function readEnvironment(artifacts) {
  return artifacts.read('environment');
}

/** Command for a plan check: an environment check referenced with `uses`, or a legacy inline command. */
export function resolveCheck(environment, check) {
  if (!check.uses) return check.command;
  const entry = environment?.checks.find(item => item.id === check.uses);
  if (!entry) throw new Error(`Environment check ${check.uses} is missing. Add it to migration-environment.json and run gems env check.`);
  const expected = check.kind === 'playable-observation' ? 'smoke' : check.kind;
  if (entry.kind !== expected) throw new Error(`Environment check ${check.uses} is a ${entry.kind} check, but ${check.id} needs a ${expected} check.`);
  return entry.command;
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Find an executable the way the CLI will launch it: a path relative to the project, or a PATH search. */
export async function locateExecutable(executable, cwd, env = process.env) {
  if (isAbsolute(executable) || /[\\/]/.test(executable)) {
    const path = resolve(cwd, executable);
    return (await isFile(path)) ? path : null;
  }
  const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH');
  const extensions = windows ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  for (const directory of (env[key] ?? '').split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const path = join(directory, executable + extension);
      if (await isFile(path)) return path;
    }
  }
  return null;
}

async function runEntry(artifacts, execute, id, command, timeoutMinutes) {
  const run = { id: randomUUID(), check_id: id, outcome: 'running' };
  return execute(artifacts, run, command, undefined, { directory: environmentDirectory, timeoutMs: (timeoutMinutes ?? 10) * 60000 });
}

/**
 * Project files the recorded commands need and a new destination lacks, written by the destination engine's
 * adapter before the preflight commands run, so an empty project passes the check without editor work.
 */
async function prepareProject(artifacts, environment) {
  const adapter = engineAdapter(artifacts.config?.target_engine);
  if (!adapter.prepareEnvironment) return null;
  const setup = await artifacts.read('setup').then(item => item.data).catch(() => null);
  try {
    const { files, summary } = await adapter.prepareEnvironment({ projectRoot: artifacts.projectRoot, environment, setup });
    return files.length ? { id: 'project-files', kind: 'project', outcome: 'passed', files, summary } : null;
  } catch (error) {
    return { id: 'project-files', kind: 'project', outcome: 'failed', failure_class: 'environment', summary: [error.message] };
  }
}

/**
 * Verify the environment record: the destination has the project files its commands need, every
 * executable exists, tool versions match, and preflight commands (for example a headless project import)
 * pass. Build and test commands are only located, not run.
 */
export async function checkEnvironment(artifacts, execute = executeTechnicalCheck) {
  const { data, digest } = await readEnvironment(artifacts);
  const results = [];
  const prepared = await prepareProject(artifacts, data);
  if (prepared) results.push(prepared);
  const missing = (kind, id, executable) => ({
    id, kind, outcome: 'failed', failure_class: 'environment',
    summary: [`Executable not found: ${executable}. Use an absolute path or put it on PATH.`]
  });

  for (const tool of data.tools) {
    const located = await locateExecutable(tool.command[0], artifacts.projectRoot);
    if (!located) {
      results.push(missing('tool', tool.id, tool.command[0]));
      continue;
    }
    if (!tool.version_args) {
      results.push({ id: tool.id, kind: 'tool', outcome: 'passed', summary: [located] });
      continue;
    }
    const run = await runEntry(artifacts, execute, tool.id, [...tool.command, ...tool.version_args], 2);
    const log = run.evidence ? await readFile(join(artifacts.outputRoot, run.evidence.path), 'utf8') : '';
    const version = outputLines(log).map(line => line.trim()).filter(Boolean)[0] ?? '';
    const mismatch = run.outcome === 'passed' && tool.expected_version && !version.includes(tool.expected_version);
    results.push({
      id: tool.id, kind: 'tool', outcome: run.outcome === 'passed' && !mismatch ? 'passed' : 'failed',
      ...(run.outcome !== 'passed' && { failure_class: run.failure_class }),
      ...(mismatch && { failure_class: 'environment' }),
      summary: mismatch ? [`Expected version ${tool.expected_version}, found: ${version}`] : run.outcome === 'passed' ? [version] : run.summary,
      evidence: run.evidence?.path
    });
  }

  for (const check of data.checks) {
    const located = await locateExecutable(check.command[0], artifacts.projectRoot);
    if (!located) {
      results.push(missing(check.kind, check.id, check.command[0]));
      continue;
    }
    if (check.kind !== 'preflight') {
      results.push({ id: check.id, kind: check.kind, outcome: 'passed', summary: [`Launchable: ${located}`] });
      continue;
    }
    const run = await runEntry(artifacts, execute, check.id, check.command, check.timeout_minutes);
    results.push({
      id: check.id, kind: 'preflight', outcome: run.outcome,
      ...(run.outcome !== 'passed' && { failure_class: run.failure_class, summary: run.summary }),
      evidence: run.evidence?.path
    });
  }
  return { digest, passed: results.every(result => result.outcome === 'passed'), results };
}
