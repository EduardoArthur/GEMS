import { publishRecord, recordDirectory } from '../shared/output-records.js';

export const evidenceRunsDirectory = 'evidence-runs';

export async function bundleEvidence(artifacts, id, { scenario, revision, candidate, file }) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id)) throw new Error('Use letters, numbers, underscores, or dashes for the evidence run ID.');
  if (![scenario, revision, candidate].every(value => typeof value === 'string' && value.trim())) {
    throw new Error('An evidence run needs a scenario, plan revision, and candidate revision.');
  }
  const files = await artifacts.evidence([...new Set(file)], undefined, { allowBundles: false });
  if (!files.length) throw new Error('Include at least one evidence file.');
  const record = { schema_version: 1, scenario, plan_revision: revision, candidate_revision: candidate, files };
  const path = await recordDirectory(artifacts.outputRoot, evidenceRunsDirectory, true);
  await publishRecord(path, `${id}.json`, record);
  return { path: `${evidenceRunsDirectory}/${id}.json`, ...record };
}
