import { readFile, readdir } from 'node:fs/promises';
import { assistant, usageReaders } from './assistants.js';
import { publishRecord, recordDirectory } from './output-records.js';
import { hasUsage, totalUsage } from './usage-counters.js';

export const metricsDirectory = 'metrics';

/** Usage stream types (`--source`) and the assistant reader that parses each one. */
export const usageSources = usageReaders.flatMap(item => item.usage.sources.map(source => [source, item.usage]));

export async function importUsage(migration, input, options) {
  const { state } = await migration.state.current();
  let attempt;
  if (options.phase === 'implementation') {
    if (!options.attempt) throw new Error('Provide the GEMS --attempt ID for implementation usage.');
    attempt = state.attempts.find(item => item.id === options.attempt);
    if (!attempt) {
      const history = await migration.history('implementation');
      attempt = history.find(event => event.type === 'attempt-started' && event.attempt?.id === options.attempt)?.attempt;
    }
    if (!attempt) throw new Error('The implementation attempt is missing from the migration history.');
    if (options.revision && options.revision !== attempt.plan_revision) {
      throw new Error('--revision does not match the implementation attempt.');
    }
  } else if (options.attempt) {
    throw new Error('--attempt applies only to implementation usage.');
  }

  // Without --source, the stream is taken to come from the configured assistant.
  const source = options.source ?? assistant(migration.artifacts.config.settings?.ide)?.usage?.sources[0];
  const reader = usageSources.find(([name]) => name === source)?.[1];
  if (!reader) throw new Error(`Pass --source with one of ${usageSources.map(([name]) => name).join(', ')}.`);
  const usage = await reader.collect(input, { ...options, source, projectRoot: migration.artifacts.projectRoot });
  const record = {
    schema_version: 1, ...usage, recorded_at: new Date().toISOString(), phase: options.phase,
    unit_id: attempt?.unit_id ?? null, attempt_id: attempt?.id ?? null,
    plan_revision: options.revision ?? attempt?.plan_revision ?? (state.phase === options.phase ? state.approval?.revision : null) ?? null,
    model: options.model ?? null, reasoning_effort: options.effort ?? null,
    duration_ms: options.duration ?? null
  };
  const path = await recordDirectory(migration.artifacts.outputRoot, metricsDirectory, true);
  const filename = `${record.id}.json`;
  try {
    await publishRecord(path, filename, record);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = JSON.parse(await readFile(await migration.artifacts.outputFile(`${metricsDirectory}/${filename}`), 'utf8'));
    const identity = ['phase', 'attempt_id', 'plan_revision', 'model', 'reasoning_effort', 'duration_ms'];
    if (identity.some(key => existing[key] !== record[key])) throw new Error('This usage stream is already attributed to a different execution.');
    if (JSON.stringify(existing.tokens) !== JSON.stringify(record.tokens) ||
        existing.samples_with_usage !== record.samples_with_usage || existing.samples_without_usage !== record.samples_without_usage) {
      throw new Error('The usage data changed after import. Keep the existing record and import only a new, non-overlapping interval.');
    }
    return existing;
  }
  return record;
}

export async function readUsageRecords(artifacts) {
  let names;
  try {
    names = await readdir(await recordDirectory(artifacts.outputRoot, metricsDirectory));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    names = [];
  }
  const records = [];
  for (const name of names.filter(file => /^[a-f0-9]{64}\.json$/.test(file))) {
    const record = JSON.parse(await readFile(await artifacts.outputFile(`${metricsDirectory}/${name}`), 'utf8'));
    if (record.schema_version !== 1 || `${record.id}.json` !== name || !record.tokens) throw new Error(`Invalid token usage record ${name}.`);
    records.push(record);
  }
  return records;
}

export function summarizeUsageRecords(records, phase) {
  // An exec stream has no per-turn timestamps, so its totals cannot be
  // combined safely with a retrospective interval from the same thread.
  const conflicts = new Set();
  for (const [index, record] of records.entries()) {
    if (!record.window) continue;
    for (const [otherIndex, other] of records.entries()) {
      if (otherIndex === index || other.thread_id !== record.thread_id) continue;
      if (!other.window || (record.window.from < other.window.to && other.window.from < record.window.to)) {
        conflicts.add(record.id);
        if (other.window) conflicts.add(other.id);
      }
    }
  }
  const filtered = records.filter(record => !phase || record.phase === phase);
  const summarize = entries => {
    const observed = entries.filter(record => !conflicts.has(record.id) && hasUsage(record.tokens));
    return {
      runs: entries.length, counted_runs: observed.length,
      uncounted_runs: entries.length - observed.length,
      partial_runs: observed.filter(record => record.coverage === 'partial').length,
      observed_tokens: totalUsage(observed.map(record => record.tokens))
    };
  };
  const group = key => Object.fromEntries([...new Set(filtered.map(record => record[key]).filter(Boolean))].sort().map(value =>
    [value, summarize(filtered.filter(record => record[key] === value))]));
  return {
    total: summarize(records), by_phase: group('phase'), by_unit: group('unit_id'),
    overlapping_imports: filtered.filter(record => conflicts.has(record.id)).map(record => record.id)
  };
}

export async function summarizeUsage(artifacts, phase) {
  return summarizeUsageRecords(await readUsageRecords(artifacts), phase);
}
