import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { childEnvironment, runProcess } from './process.js';

/** Run the installed GE-MS CLI and parse its JSON output. Errors are returned, not thrown. */
export async function gemsJson(entry, cwd, args) {
  const result = await runProcess(process.execPath, [entry, ...args], { cwd, env: childEnvironment() });
  try {
    return { value: JSON.parse(result.stdout), exitCode: result.exitCode };
  } catch {
    const message = (result.stderr || result.stdout || result.error || '').trim().split('\n').slice(-3).join(' ');
    return { error: message || `exit ${result.exitCode}`, exitCode: result.exitCode };
  }
}

/**
 * What the scripted developer can observe: the recorded migration state, the reviewable plan and
 * whether setup exists. It depends only on GE-MS records, never on the agent's wording.
 */
export async function observe({ entry, cwd, outputFolder }) {
  // Newer GE-MS prints a compact status by default; --full is the complete state. 0809196 rejects --full.
  let status = await gemsJson(entry, cwd, ['status', '--full']);
  if (status.exitCode !== 0 || !status.value) status = await gemsJson(entry, cwd, ['status']);
  const state = status.value ?? null;
  let plan = null;
  let planError = null;
  if (state && state.phase !== 'diagnosis') {
    const review = await gemsJson(entry, cwd, ['plan', 'review', '--format', 'json']);
    if (review.value?.plan) {
      const { plan: data, digest } = review.value;
      plan = {
        revision: data.revision, digest,
        exceptions: (data.content_mappings ?? []).some(item => item.mode === 'exception'),
        final_validation_unit: data.final_validation_unit ?? null
      };
    } else {
      planError = review.error ?? 'Plan review returned no plan.';
    }
  }
  const setupExists = await access(join(cwd, outputFolder, 'migration-setup.json')).then(() => true, () => false);
  return { state, stateError: status.error ?? null, plan, planError, setupExists, sequence: state?.sequence ?? null };
}
