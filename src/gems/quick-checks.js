import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { recordDirectory } from './output-records.js';
import { staticChecks } from './static-checks.js';
import { executeTechnicalCheck } from './technical-checks.js';

/**
 * Level 0 of the validation pyramid: run after each edit, cost seconds, print a few lines. It combines the
 * engine-independent static checks with the `quick` commands of the environment record (for example a
 * script parser). Passing command results are cached by command and file content, so repeating the check
 * on unchanged files costs nothing.
 */
export const quickDirectory = 'quick-checks';
const maxIssues = 20;

const matches = (check, file) => !check.extensions?.length || check.extensions.includes(extname(file).toLowerCase());

async function readCache(directory) {
  try {
    return JSON.parse(await readFile(join(directory, 'cache.json'), 'utf8'));
  } catch {
    return {};
  }
}

export async function runQuickChecks({ artifacts, engineId, files, environment, execute = executeTechnicalCheck }) {
  const issues = (await staticChecks(engineId, artifacts.projectRoot, files)).map(issue => ({ source: 'static', ...issue }));
  const fingerprints = files.length ? await artifacts.fingerprints(files) : {};
  const present = files.filter(file => fingerprints[file]);
  const commands = [];
  for (const check of environment?.checks.filter(item => item.kind === 'quick') ?? []) {
    const targets = present.filter(file => matches(check, file));
    if (!targets.length) continue;
    if (check.per_file) {
      for (const file of targets) commands.push({ check, files: [file], command: check.command.map(part => part.replaceAll('{file}', file)) });
    } else {
      commands.push({ check, files: targets, command: check.command });
    }
  }
  let ran = 0;
  let cached = 0;
  if (commands.length) {
    const directory = await recordDirectory(artifacts.outputRoot, quickDirectory, true);
    const cache = await readCache(directory);
    for (const entry of commands) {
      const key = createHash('sha256').update(JSON.stringify([entry.command, entry.files.map(file => fingerprints[file])])).digest('hex');
      if (cache[key]) {
        cached++;
        continue;
      }
      ran++;
      const run = await execute(artifacts, { id: randomUUID(), check_id: entry.check.id, outcome: 'running' }, entry.command, undefined, {
        directory: quickDirectory, timeoutMs: (entry.check.timeout_minutes ?? 2) * 60000
      });
      if (run.outcome === 'passed') {
        cache[key] = { check_id: entry.check.id, files: entry.files };
        continue;
      }
      for (const line of run.summary ?? [run.error ?? 'Failed.']) {
        issues.push({
          source: entry.check.id, file: entry.files.length === 1 ? entry.files[0] : undefined, severity: 'error',
          rule: run.failure_class, message: line, log: run.evidence?.path
        });
      }
    }
    await writeFile(join(directory, 'cache.json'), `${JSON.stringify(cache, null, 2)}\n`);
  }
  const errors = issues.filter(issue => issue.severity === 'error');
  return {
    passed: errors.length === 0,
    files: present.length,
    errors: errors.length,
    warnings: issues.length - errors.length,
    commands_run: ran,
    commands_cached: cached,
    issues: [...errors, ...issues.filter(issue => issue.severity !== 'error')].slice(0, maxIssues)
  };
}
