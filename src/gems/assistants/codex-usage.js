import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { delta, hasUsage, readCounters, totalUsage } from '../usage-counters.js';

/**
 * Token usage from Codex. Codex records each chat (thread) in a local JSONL session log under
 * `CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<thread>.jsonl`, with cumulative `token_count`
 * events, and exposes the current thread as `CODEX_THREAD_ID`. `codex exec --json` streams one run
 * with its per-turn usage. Everything specific to those formats lives here.
 */

const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const sessionPattern = new RegExp(`^${uuid}$`);
const rolloutPattern = new RegExp(`^rollout-.*-(${uuid})\\.jsonl$`, 'i');
const digest = text => createHash('sha256').update(text).digest('hex');

async function directoryEntries(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function parseTime(value) {
  const milliseconds = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value ?? '') ? Date.parse(value) : NaN;
  if (!Number.isFinite(milliseconds)) throw new Error('Provide --from and --to as ISO timestamps with a timezone.');
  return milliseconds;
}

/** Session logs of the given threads, by thread ID. */
async function findSessionLogs(ids, root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')) {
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

/**
 * Check that a session log belongs to this thread and project and, for each range { from, to },
 * collect the token deltas inside it (`samples`) and the readings without usage (`missing`).
 */
async function readSamples(file, projectRoot, threadId, ranges) {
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

/** Read a `codex exec --json` stream (`codex-exec`) or an interval of a session log (`codex-session`). */
async function collect(input, { source, from, to, projectRoot }) {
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
    const line = raw.replace(/^﻿/, '');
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

export const codexUsage = {
  label: 'Codex',
  sources: ['codex-exec', 'codex-session'],
  validSession: id => sessionPattern.test(id ?? ''),
  currentSession: () => {
    const id = process.env.CODEX_THREAD_ID?.toLowerCase();
    return sessionPattern.test(id ?? '') ? id : null;
  },
  findSessionLogs,
  readSamples,
  collect
};
