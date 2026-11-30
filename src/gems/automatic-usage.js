import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { publishRecord, recordDirectory } from './output-records.js';
import { metricsDirectory, readSessionSamples, readUsageRecords, summarizeUsageRecords, totalUsage } from './token-usage.js';

const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const threadPattern = new RegExp(`^${uuid}$`);
const bindingPattern = new RegExp(`^codex-(${uuid})\\.json$`);
const rolloutPattern = new RegExp(`^rollout-.*-(${uuid})\\.jsonl$`, 'i');

async function directoryEntries(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function findCodexLogs(ids, root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')) {
  const wanted = new Set(ids);
  const logs = new Map();
  if (!wanted.size) return logs;
  async function walk(directory, depth) {
    for (const entry of await directoryEntries(directory)) {
      if (logs.size === wanted.size) return;
      const path = join(directory, entry.name);
      if (depth < 3 && entry.isDirectory() && /^\d+$/.test(entry.name)) await walk(path, depth + 1);
      if (depth !== 3 || !entry.isFile()) continue;
      const id = rolloutPattern.exec(entry.name)?.[1].toLowerCase();
      if (wanted.has(id)) logs.set(id, path);
    }
  }
  await walk(root, 0);
  return logs;
}

async function trackingIds(artifacts) {
  try {
    const path = await recordDirectory(artifacts.outputRoot, metricsDirectory);
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter(entry => entry.isFile()).map(entry => bindingPattern.exec(entry.name)?.[1]).filter(Boolean).sort();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

export async function trackCodexUsage(artifacts, requestedThread = process.env.CODEX_THREAD_ID) {
  const threadId = requestedThread?.toLowerCase();
  if (!threadPattern.test(threadId ?? '')) throw new Error('Run usage track in the migration Codex chat or provide --thread with its Codex thread ID.');
  if ((await trackingIds(artifacts)).includes(threadId)) return { thread_id: threadId, tracking: true };
  const log = (await findCodexLogs([threadId])).get(threadId);
  if (!log) throw new Error('The corresponding local Codex session log was not found.');
  await readSessionSamples(log, artifacts.projectRoot, threadId, []);
  const path = await recordDirectory(artifacts.outputRoot, metricsDirectory, true);
  try {
    await publishRecord(path, `codex-${threadId}.json`, { schema_version: 1, thread_id: threadId });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return { thread_id: threadId, tracking: true };
}

export async function autoTrackCodexUsage(artifacts) {
  if (artifacts.config.settings?.ide !== 'codex' || !process.env.CODEX_THREAD_ID) return;
  try {
    await trackCodexUsage(artifacts);
  } catch (error) {
    return error.message;
  }
}

function phaseRanges(history, now) {
  const transitions = history.filter(event => Date.parse(event.timestamp) <= now &&
    ['initialized', 'phase-advanced', 'replanned'].includes(event.type));
  return transitions.map((event, index) => ({
    phase: event.next ?? event.phase,
    from: Date.parse(event.timestamp),
    to: transitions[index + 1] ? Date.parse(transitions[index + 1].timestamp) : now,
    start_sequence: event.sequence,
    closed_by: transitions[index + 1]?.sequence
  })).filter(range => range.phase !== 'complete' && range.from < range.to);
}

export async function migrationUsageReport(migration, phase, cutoff = Date.now()) {
  const { artifacts } = migration;
  const manual = await readUsageRecords(artifacts);
  const tracked = await trackingIds(artifacts);
  const manualThreads = new Set(manual.map(record => record.thread_id.toLowerCase()));
  const eligible = tracked.filter(id => !manualThreads.has(id));
  const logs = await findCodexLogs(eligible);
  const warnings = [];
  const ranges = phaseRanges(await migration.history(), cutoff);
  const automatic = [];
  for (const threadId of tracked) {
    if (manualThreads.has(threadId)) {
      warnings.push('A tracked thread has manual imports. Its automatic totals are omitted to avoid double counting.');
      continue;
    }
    const log = logs.get(threadId);
    if (!log) {
      warnings.push('A tracked local Codex session is unavailable.');
      continue;
    }
    const windows = ranges.map(range => ({ ...range, samples: [], missing: 0 }));
    try {
      await readSessionSamples(log, artifacts.projectRoot, threadId, windows);
    } catch (error) {
      warnings.push(error.message);
      continue;
    }
    for (const window of windows) {
      if (!window.samples.length && !window.missing && !window.closed_by) continue;
      const record = {
        id: `automatic-${threadId}-${window.start_sequence}`,
        thread_id: threadId,
        phase: window.phase,
        coverage: window.samples.length ? 'partial' : 'unknown',
        tokens: totalUsage(window.samples)
      };
      automatic.push(record);
    }
  }
  return {
    ...summarizeUsageRecords([...manual, ...automatic], phase),
    tracking: {
      tracked_threads: tracked.length, observed_threads: new Set(automatic.filter(record => record.coverage === 'partial').map(record => record.thread_id)).size,
      as_of: new Date(cutoff).toISOString(),
      warnings: [...new Set(warnings)]
    }
  };
}

export async function checkpointUsage(migration, expectedPhase, warning) {
  const closed = await migration.state.current();
  if (closed.type !== 'phase-advanced' || closed.phase !== expectedPhase) {
    return { warning: 'The migration state changed before usage could be recorded.' };
  }
  const result = await migrationUsageReport(migration, undefined, Date.parse(closed.timestamp));
  if (warning && !result.tracking.tracked_threads) result.tracking.warnings.push(warning);
  const checkpoint = {
    schema_version: 1, event_sequence: closed.sequence, phase: closed.phase, closed_at: closed.timestamp,
    phase_total: result.by_phase[closed.phase] ?? null,
    migration_total: result.total, tracking: result.tracking
  };
  const path = await recordDirectory(migration.artifacts.outputRoot, metricsDirectory, true);
  const filename = `phase-${String(closed.sequence).padStart(12, '0')}.json`;
  const relativePath = `${metricsDirectory}/${filename}`;
  try {
    await publishRecord(path, filename, checkpoint);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stored = JSON.parse(await readFile(await migration.artifacts.outputFile(relativePath), 'utf8'));
    return { ...stored, path: relativePath };
  }
  return { ...checkpoint, path: relativePath };
}
