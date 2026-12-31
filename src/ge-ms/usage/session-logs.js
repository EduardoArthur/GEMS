import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import zlib from 'node:zlib';
import { sha256 } from '../shared/project-files.js';
import { hasUsage, totalUsage } from './usage-counters.js';

/**
 * What the assistants' session logs have in common. A log is a file of JSON lines, sometimes compressed with
 * zstd once the session is archived (`.jsonl.zst`), named after the session's UUID.
 */
export const sessionLogPattern = /\.jsonl(?:\.zst)?$/i;
export const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const sessionPattern = new RegExp(`^${uuid}$`);

export const validSession = id => sessionPattern.test(id ?? '');

/** The session an assistant exposes to its child processes in an environment variable, or null. */
export function sessionFromEnvironment(name) {
  const id = process.env[name]?.toLowerCase();
  return validSession(id) ? id : null;
}

/** Entries of a folder; a folder the assistant has not created yet is empty. */
export async function directoryEntries(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/** Node 22.15 and later decompress zstd natively; older versions use the `zstd` command. */
export async function readLogText(path) {
  const bytes = await readFile(path);
  if (!/\.zst$/i.test(path)) return bytes.toString('utf8');
  if (typeof zlib.zstdDecompressSync === 'function') return zlib.zstdDecompressSync(bytes).toString('utf8');
  const result = spawnSync('zstd', ['-dc', path], { maxBuffer: 1024 * 1024 * 1024, windowsHide: true });
  if (result.status === 0) return result.stdout.toString('utf8');
  throw new Error('This session log is compressed (.zst). Run GE-MS with Node.js 22.15 or newer, or install the zstd command.');
}

export const logLines = text => text.split(/\r?\n/).map(line => line.replace(/^\uFEFF/, '')).filter(line => line.trim());

export async function readLogEvents(path) {
  const events = [];
  for (const line of logLines(await readLogText(path))) {
    try {
      events.push(JSON.parse(line));
    } catch {
      // A line cut by a running session is skipped.
    }
  }
  return events;
}

function parseTime(value) {
  const milliseconds = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value ?? '') ? Date.parse(value) : NaN;
  if (!Number.isFinite(milliseconds)) throw new Error('Provide --from and --to as ISO timestamps with a timezone.');
  return milliseconds;
}

/** The interval of a retrospective import, in milliseconds: `from` inclusive, `to` exclusive. */
export function parseWindow(from, to) {
  const window = { from: parseTime(from), to: parseTime(to) };
  if (window.from >= window.to) throw new Error('--from must precede --to.');
  return window;
}

/** Usage record of a session interval. Its coverage is never complete: the log may miss a running response. */
export function retrospectiveUsage(source, threadId, { from, to }, readings) {
  const observed = readings.filter(hasUsage);
  return {
    id: sha256(`session:${threadId}:${from}:${to}`),
    source, thread_id: threadId,
    window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
    status: 'retrospective',
    samples_with_usage: observed.length,
    samples_without_usage: readings.length - observed.length,
    tokens: totalUsage(observed),
    coverage: observed.length ? 'partial' : 'unknown'
  };
}

/** Assign each { at, counters } reading to the range { from, to, samples, missing } that contains it. */
export function assignReadings(readings, ranges) {
  for (const { at, counters } of readings) {
    const range = ranges.find(item => item.from <= at && at < item.to);
    if (!range) continue;
    if (hasUsage(counters)) range.samples.push(counters);
    else range.missing++;
  }
}
