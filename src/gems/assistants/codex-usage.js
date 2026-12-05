import { createHash } from 'node:crypto';
import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { readLogEvents, readLogText } from '../session-logs.js';
import { delta, hasUsage, readCounters, totalUsage } from '../usage-counters.js';

/**
 * Token usage from Codex. Codex records each chat (thread) in a session log under
 * `CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<thread>.jsonl`, compressed to `.jsonl.zst` once
 * archived, and exposes the current thread as `CODEX_THREAD_ID`. The first event (`session_meta`) names the
 * thread, its working directory and, for a subagent, `parent_thread_id`. `token_count` events carry the
 * cumulative `total_token_usage` and the last turn's `last_token_usage`. `codex exec --json` streams one
 * run with its per-turn usage. Everything specific to those formats lives here.
 */

const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const sessionPattern = new RegExp(`^${uuid}$`);
const rolloutPattern = new RegExp(`^rollout-.*-(${uuid})\\.jsonl(?:\\.zst)?$`, 'i');
const digest = text => createHash('sha256').update(text).digest('hex');
const sessionsRoot = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');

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

/** Session logs under `<root>/<yyyy>/<mm>/<dd>/`, optionally only from the day before `since` on. */
async function rollouts(root = sessionsRoot(), since = null) {
  const first = since === null ? null : new Date(since - 24 * 3600 * 1000).toISOString().slice(0, 10);
  const found = [];
  async function walk(directory, depth, day) {
    for (const entry of await directoryEntries(directory)) {
      const path = join(directory, entry.name);
      if (depth < 3 && entry.isDirectory() && /^\d+$/.test(entry.name)) {
        const next = [...day, entry.name];
        if (first && next.length === 3 && next.join('-') < first) continue;
        await walk(path, depth + 1, next);
      } else if (depth === 3 && entry.isFile()) {
        const id = rolloutPattern.exec(entry.name)?.[1].toLowerCase();
        if (id) found.push({ id, path });
      }
    }
  }
  await walk(root, 0, []);
  return found;
}

/** Session logs of the given threads, by thread ID. */
async function findSessionLogs(ids, root) {
  const wanted = new Set(ids);
  const logs = new Map();
  if (!wanted.size) return logs;
  for (const { id, path } of await rollouts(root)) if (wanted.has(id)) logs.set(id, path);
  return logs;
}

/** Subagent threads (and their own subagents) of the given threads, from `parent_thread_id`. */
async function childSessions(parentIds, since = null, root) {
  const candidates = [];
  for (const rollout of await rollouts(root, since)) {
    const first = (await readLogText(rollout.path).catch(() => '')).split('\n', 1)[0];
    let meta = null;
    try {
      meta = JSON.parse(first).payload;
    } catch {
      continue;
    }
    const parent = meta?.parent_thread_id?.toLowerCase();
    if (parent) candidates.push({ ...rollout, parent });
  }
  const family = new Set(parentIds);
  const children = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const candidate of candidates) {
      if (family.has(candidate.parent) && !family.has(candidate.id)) {
        family.add(candidate.id);
        children.push(candidate);
        grew = true;
      }
    }
  }
  return children;
}

/**
 * Token usage of each turn: the difference of the cumulative totals. The first reading, and a reading after
 * the counter restarted (it can drop mid-session, for example on a resumed or compacted thread), use
 * `last_token_usage` instead: a subagent's counter can start from the context it inherited.
 */
function turnUsage(info, previous) {
  const current = readCounters(info.total_token_usage);
  const restarted = previous && Object.keys(current).some(key => current[key] !== null && previous[key] !== null && current[key] < previous[key]);
  if (previous && !restarted) return { current, change: delta(current, previous) };
  const last = info.last_token_usage ? readCounters(info.last_token_usage) : null;
  return { current, change: last && hasUsage(last) ? last : current };
}

/**
 * Check that a session log belongs to this thread and project and, for each range { from, to },
 * collect the token usage of the turns inside it (`samples`) and the readings without usage (`missing`).
 */
async function readSamples(file, projectRoot, threadId, ranges) {
  const events = await readLogEvents(file);
  const session = events[0]?.payload;
  if (!events.length) throw new Error('The Codex session is empty.');
  if (events[0].type !== 'session_meta' || session?.id?.toLowerCase() !== threadId ||
      typeof session.cwd !== 'string' || relative(projectRoot, await realpath(session.cwd)) !== '') {
    throw new Error('The Codex session does not match this thread and destination project.');
  }
  if (!ranges.length) return;
  let previous;
  for (const event of events.slice(1)) {
    if (event.type !== 'event_msg' || event.payload?.type !== 'token_count' || !event.payload.info?.total_token_usage) continue;
    const at = Date.parse(event.timestamp);
    if (!Number.isFinite(at)) continue;
    const { current, change } = turnUsage(event.payload.info, previous);
    const range = ranges.find(item => item.from <= at && at < item.to);
    if (range) {
      if (hasUsage(change)) range.samples.push(change);
      else range.missing++;
    }
    previous = current;
  }
}

async function streamLines(input) {
  if (input !== '-') return (await readLogText(input)).split(/\r?\n/);
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text.split(/\r?\n/);
}

/** Read a `codex exec --json` stream (`codex-exec`) or an interval of a session log (`codex-session`). */
async function collect(input, { source, from, to, projectRoot }) {
  const session = source === 'codex-session';
  if (!session && (from || to)) throw new Error('--from and --to apply only to codex-session logs.');
  const start = session ? parseTime(from) : undefined;
  const end = session ? parseTime(to) : undefined;
  if (session && start >= end) throw new Error('--from must precede --to.');

  const hash = createHash('sha256');
  let threadId;
  let previous;
  let first = true;
  let failed = false;
  let open = false;
  let missing = 0;
  const observed = [];
  for (const raw of await streamLines(input)) {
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
      const { current, change } = turnUsage(event.payload.info, previous);
      if (at >= start) {
        if (hasUsage(change)) observed.push(change);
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
  childSessions,
  readSamples,
  collect
};
