import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { createInterface } from 'node:readline';
import { publishRecord, recordDirectory } from './output-records.js';

const fields = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'cache_write_input_tokens'];
export const metricsDirectory = 'metrics';
const counter = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const digest = text => createHash('sha256').update(text).digest('hex');

function readCounters(usage) {
  return Object.fromEntries(fields.map(key => [key, counter(usage?.[key])]));
}

export function totalUsage(values) {
  const counts = Object.fromEntries(fields.map(key => {
    const readings = values.map(value => counter(value[key]));
    return [key, readings.length && readings.every(count => count !== null)
      ? counter(readings.reduce((sum, count) => sum + count, 0)) : null];
  }));
  return { ...counts, total_tokens: hasUsage(counts) ? counter(counts.input_tokens + counts.output_tokens) : null };
}

function delta(current, previous) {
  return Object.fromEntries(fields.map(key => [key,
    current[key] === null || previous[key] === null ? null : counter(current[key] - previous[key])
  ]));
}

function hasUsage(usage) {
  return counter(usage.input_tokens) !== null && counter(usage.output_tokens) !== null;
}

function parseTime(value) {
  const milliseconds = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value ?? '') ? Date.parse(value) : NaN;
  if (!Number.isFinite(milliseconds)) throw new Error('Provide --from and --to as ISO timestamps with a timezone.');
  return milliseconds;
}

export async function collectUsage(input, { source, from, to, projectRoot }) {
  const session = source === 'codex-session';
  if (!session && (from || to)) throw new Error('--from and --to apply only to codex-session logs.');
  const start = session ? parseTime(from) : undefined;
  const end = session ? parseTime(to) : undefined;
  if (session && start >= end) throw new Error('--from must precede --to.');

  const stream = input === '-' ? process.stdin : createReadStream(input);
  const hash = createHash('sha256');
  let threadId;
  let previous;
  let first = true;
  let failed = false;
  let open = false;
  let missing = 0;
  const observed = [];
  for await (const raw of createInterface({ input: stream, crlfDelay: Infinity })) {
    const line = raw.replace(/^\uFEFF/, '');
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error('Invalid JSONL usage stream. Supply only Codex JSONL output.');
    }
    if (!event || typeof event !== 'object') throw new Error('Invalid Codex event in the usage stream.');

    if (session) {
      if (first) {
        const cwd = event.payload?.cwd;
        if (event.type !== 'session_meta' || typeof cwd !== 'string' ||
            relative(projectRoot, await realpath(cwd)) !== '') {
          throw new Error('The selected Codex session was not recorded in this destination project.');
        }
        threadId = event.payload.id;
        first = false;
      }
      if (event.type !== 'event_msg' || event.payload?.type !== 'token_count') continue;
      const at = Date.parse(event.timestamp);
      if (!(at < end)) continue;
      if (!event.payload.info?.total_token_usage) continue;
      const current = readCounters(event.payload.info.total_token_usage);
      if (at >= start) {
        const change = previous && delta(current, previous);
        if (change && hasUsage(change)) observed.push(change);
        else missing++;
      }
      previous = current;
      continue;
    }

    hash.update(`${line}\n`);
    if (event.type === 'thread.started') {
      if (threadId) throw new Error('Import each codex exec run separately.');
      threadId = event.thread_id;
    }
    if (event.type === 'turn.started') {
      if (open) missing++;
      open = true;
    }
    if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      open = false;
      if (event.type === 'turn.failed') failed = true;
      const usage = readCounters(event.usage);
      if (hasUsage(usage)) observed.push(usage);
      else missing++;
    }
  }
  if (typeof threadId !== 'string' || !threadId) throw new Error('The stream has no Codex thread identifier.');
  if (open) missing++;

  const window = session ? { from: new Date(start).toISOString(), to: new Date(end).toISOString() } : undefined;
  return {
    id: session ? digest(`session:${threadId}:${start}:${end}`) : hash.digest('hex'),
    source, thread_id: threadId, window,
    status: session ? 'retrospective' : failed ? 'failed' : open ? 'interrupted' : observed.length ? 'completed' : 'unknown',
    samples_with_usage: observed.length,
    samples_without_usage: missing,
    tokens: totalUsage(observed),
    coverage: observed.length ? (session || missing ? 'partial' : 'reported') : 'unknown'
  };
}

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

  const usage = await collectUsage(input, { ...options, projectRoot: migration.artifacts.projectRoot });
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

export async function readSessionSamples(file, projectRoot, threadId, ranges) {
  const input = createReadStream(file);
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    let first = true;
    let previous;
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (!first && !line.includes('"token_count"')) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (first) {
        first = false;
        const session = event.payload;
        if (event.type !== 'session_meta' || session?.id?.toLowerCase() !== threadId ||
            typeof session.cwd !== 'string' || relative(projectRoot, await realpath(session.cwd)) !== '') {
          throw new Error('The Codex session does not match this thread and destination project.');
        }
        if (!ranges.length) return;
        continue;
      }
      if (event.type !== 'event_msg' || event.payload?.type !== 'token_count') continue;
      const usage = event.payload.info?.total_token_usage;
      if (!usage) continue;
      const at = Date.parse(event.timestamp);
      if (!Number.isFinite(at)) continue;
      const current = readCounters(usage);
      const range = ranges.find(item => item.from <= at && at < item.to);
      if (range) {
        const change = previous && delta(current, previous);
        if (change && hasUsage(change)) range.samples.push(change);
        else range.missing++;
      }
      previous = current;
    }
    if (first) throw new Error('The Codex session is empty.');
  } finally {
    lines.close();
    input.destroy();
  }
}
