import { readdir, readFile } from 'node:fs/promises';
import { assistant, usageReaders } from '../assistants.js';
import { publishRecord, recordDirectory } from '../shared/output-records.js';
import { metricsDirectory, readUsageRecords, summarizeUsageRecords } from './token-usage.js';
import { totalUsage } from './usage-counters.js';

/**
 * Optional token usage: nothing is read or recorded until the developer runs `ge-ms usage track` in the
 * migration. A tracked assistant session is bound to it with a record
 * `<assistant>-<session>.json` in the metrics folder, and its local session log is read by phase. How to
 * find and read a session log is up to the assistant's usage reader (see assistants.js).
 */

async function trackedSessions(artifacts) {
  let entries;
  try {
    entries = await readdir(await recordDirectory(artifacts.outputRoot, metricsDirectory), { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
  const sessions = [];
  for (const entry of entries.filter(item => item.isFile())) {
    for (const reader of usageReaders) {
      const prefix = `${reader.id}-`;
      if (!entry.name.startsWith(prefix) || !entry.name.endsWith('.json')) continue;
      const session = entry.name.slice(prefix.length, -'.json'.length);
      if (reader.usage.validSession(session)) sessions.push({ assistant: reader.id, session });
    }
  }
  return sessions.sort((a, b) => `${a.assistant}:${a.session}`.localeCompare(`${b.assistant}:${b.session}`));
}

function usageReader(artifacts, assistantId = artifacts.config.settings?.ide) {
  const reader = assistant(assistantId);
  if (!reader?.usage) {
    const available = usageReaders.map(item => item.id).join(', ');
    throw new Error(`Token tracking reads the local sessions of ${available}. Pass --assistant with one of them.`);
  }
  return reader;
}

/** Bind an assistant session (the current one by default) to this migration. */
export async function trackUsage(artifacts, { assistant: assistantId, session: requested } = {}) {
  const { id, usage } = usageReader(artifacts, assistantId);
  const session = (requested ?? usage.currentSession())?.toLowerCase();
  if (!usage.validSession(session)) {
    throw new Error(`Run usage track in the migration ${usage.label} chat or provide --thread with its ${usage.label} session ID.`);
  }
  if ((await trackedSessions(artifacts)).some(item => item.assistant === id && item.session === session)) return { assistant: id, thread_id: session, tracking: true };
  const log = (await usage.findSessionLogs([session])).get(session);
  if (!log) throw new Error(`The corresponding local ${usage.label} session log was not found.`);
  await usage.readSamples(log, artifacts.projectRoot, session, []);
  const path = await recordDirectory(artifacts.outputRoot, metricsDirectory, true);
  try {
    await publishRecord(path, `${id}-${session}.json`, { schema_version: 1, thread_id: session });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return { assistant: id, thread_id: session, tracking: true };
}

/** With tracking on, also track the current session of the configured assistant, when it has a usage reader. */
export async function autoTrackUsage(artifacts) {
  const usage = assistant(artifacts.config.settings?.ide)?.usage;
  if (!usage?.currentSession()) return;
  try {
    if ((await trackedSessions(artifacts)).length) await trackUsage(artifacts);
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
  const tracked = await trackedSessions(artifacts);
  const manualSessions = new Set(manual.map(record => record.thread_id.toLowerCase()));
  const logs = new Map();
  for (const reader of usageReaders) {
    const eligible = tracked.filter(item => item.assistant === reader.id && !manualSessions.has(item.session)).map(item => item.session);
    for (const [session, path] of await reader.usage.findSessionLogs(eligible)) logs.set(`${reader.id}:${session}`, path);
  }
  const warnings = [];
  const ranges = phaseRanges(await migration.history(), cutoff);
  const automatic = [];
  let subagentSessions = 0;
  // Records of one session by phase; a closed phase without readings is reported as unknown for tracked sessions only.
  const record = (sessionId, windows, tracked) => {
    for (const window of windows) {
      if (!window.samples.length && !window.missing && !(window.closed_by && tracked)) continue;
      automatic.push({
        id: `automatic-${sessionId}-${window.start_sequence}`,
        thread_id: sessionId,
        phase: window.phase,
        coverage: window.samples.length ? 'partial' : 'unknown',
        tokens: totalUsage(window.samples)
      });
    }
  };
  const newWindows = () => ranges.map(range => ({ ...range, samples: [], missing: 0 }));
  // A subagent can also be tracked or imported, or be reached through two tracked threads: it counts once.
  const counted = new Set([...manualSessions, ...tracked.map(({ session }) => session)]);
  for (const { assistant: assistantId, session } of tracked) {
    const { usage } = assistant(assistantId);
    // A session with manual imports is left to them; its subagents are still counted unless imported too.
    const log = logs.get(`${assistantId}:${session}`);
    if (manualSessions.has(session)) {
      warnings.push('A tracked thread has manual imports. Its automatic totals are omitted to avoid double counting.');
    } else if (!log) {
      warnings.push(`A tracked local ${usage.label} session is unavailable.`);
    } else {
      const windows = newWindows();
      try {
        await usage.readSamples(log, artifacts.projectRoot, session, windows);
        record(session, windows, true);
      } catch (error) {
        warnings.push(error.message);
      }
    }
    // Subagents that keep their own sessions (Codex) are counted too, each under its own session ID.
    for (const child of usage.childSessions ? await usage.childSessions([session], ranges[0]?.from ?? null) : []) {
      if (counted.has(child.id)) continue;
      counted.add(child.id);
      const windows = newWindows();
      try {
        await usage.readSamples(child.path, artifacts.projectRoot, child.id, windows);
        record(child.id, windows, false);
        subagentSessions++;
      } catch (error) {
        warnings.push(`A subagent session was not counted: ${error.message}`);
      }
    }
  }
  return {
    ...summarizeUsageRecords([...manual, ...automatic], phase),
    tracking: {
      tracked_threads: tracked.length, subagent_sessions: subagentSessions, observed_threads: new Set(automatic.filter(record => record.coverage === 'partial').map(record => record.thread_id)).size,
      as_of: new Date(cutoff).toISOString(),
      warnings: [...new Set(warnings)]
    }
  };
}

/** Usage of the phase that just closed; undefined when the developer did not turn tracking on. */
export async function checkpointUsage(migration, expectedPhase, warning) {
  if (!(await trackedSessions(migration.artifacts)).length) return;
  const closed = await migration.state.current();
  if (closed.type !== 'phase-advanced' || closed.phase !== expectedPhase) {
    return { warning: 'The migration state changed before usage could be recorded.' };
  }
  const result = await migrationUsageReport(migration, undefined, Date.parse(closed.timestamp));
  if (warning) result.tracking.warnings.push(warning);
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
