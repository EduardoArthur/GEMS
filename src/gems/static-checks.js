import { join } from 'node:path';
import { engineAdapter, projectSkip } from './engine-adapters.js';
import { exists, readText, toPosix } from './project-files.js';

/**
 * Deterministic project checks that need no engine installation. They resolve the references the engine
 * would resolve when it loads the project: missing files, unregistered resources and malformed records.
 * Each issue has a severity: errors fail the quick check, warnings are reported only. The engine-specific
 * checks live in each engine's adapter (`engine-profiles/<id>/adapter.js`).
 */

async function generic(root, files) {
  const issues = [];
  for (const file of files.filter(item => /\.json$/i.test(item))) {
    const text = await readText(join(root, file));
    if (text === null) continue;
    try {
      JSON.parse(text.replace(/^﻿/, ''));
    } catch (error) {
      issues.push({ file, severity: 'error', rule: 'json', message: `Invalid JSON: ${error.message}` });
    }
  }
  return issues;
}

/** Run the generic checks and the destination engine's checks over the given project-relative files. */
export async function staticChecks(engineId, projectRoot, files) {
  const present = [];
  for (const file of files) {
    if (await exists(join(projectRoot, file))) present.push(toPosix(file));
  }
  const adapter = engineAdapter(engineId);
  return [
    ...await generic(projectRoot, present),
    ...(adapter.staticChecks ? await adapter.staticChecks(projectRoot, present, { skip: projectSkip }) : [])
  ];
}
