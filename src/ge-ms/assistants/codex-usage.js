import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { text as streamText } from 'node:stream/consumers';
import { sha256 } from '../shared/project-files.js';
import {
  assignReadings, directoryEntries, logLines, parseWindow, readLogEvents, readLogText, retrospectiveUsage, sessionFromEnvironment, uuid, validSession
} from '../usage/session-logs.js';
import { delta, hasUsage, readCounters, totalUsage } from '../usage/usage-counters.js';

/**
 * Token usage from Codex. Codex records each chat (thread) in a session log under
 * `CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<thread>.jsonl`, compressed to `.jsonl.zst` once
 * archived, and exposes the current thread as `CODEX_THREAD_ID`. The first event (`session_meta`) names the
 * thread, its working directory and, for a subagent, `parent_thread_id`. `token_count` events carry the
 * cumulative `total_token_usage` and the last turn's `last_token_usage`. `codex exec --json` streams one
 * run with its per-turn usage. Everything specific to those formats lives here.
 */
const rolloutPattern = new RegExp(`^rollout-.*-(${uuid})\\.jsonl(?:\\.zst)?$`, 'i');
const sessionsRoot = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');

/** Session logs under `<root>/<yyyy>/<mm>/<dd>/`, optionally only from the day before `since` on. */
async function rollouts(root = sessionsRoot(), since = null) {
  const first = since === null ? null : new Date(since - 24 * 3600 * 1000).toISOString().slice(0, 10);
  const found = [];
  async function walk(directory, day) {
    for (const entry of await directoryEntries(directory)) {
      const path = join(directory, entry.name);
      if (day.length < 3 && entry.isDirectory() && /^\d+$/.test(entry.name)) {
        const next = [...day, entry.name];
        if (!first || next.length < 3 || next.join('-') >= first) await walk(path, next);
      } else if (day.length === 3 && entry.isFile()) {
        const id = rolloutPattern.exec(entry.name)?.[1].toLowerCase();
        if (id) found.push({ id, path });
      }
    }
  }
  await walk(root, []);
  return found;
}

async function findSessionLogs(ids, root) {
  const wanted = new Set(ids);
  if (!wanted.size) return new Map();
  return new Map((await rollouts(root)).filter(({ id }) => wanted.has(id)).map(({ id, path }) => [id, path]));
}

/** Subagent threads (and their own subagents) of the given threads, from `parent_thread_id`. */
async function childSessions(parentIds, since = null, root) {
  const candidates = [];
  for (const rollout of await rollouts(root, since)) {
    const [first] = (await readLogText(rollout.path).catch(() => '')).split('\n', 1);
    try {
      const parent = JSON.parse(first).payload?.parent_thread_id?.toLowerCase();
      if (parent) candidates.push({ ...rollout, parent });
    } catch {
      // A log without a readable first event has no known parent.
    }
  }
  const family = new Set(parentIds);
  const children = [];
  let grew;
  do {
    grew = false;
    for (const candidate of candidates) {
      // One at a time: a session with two logs (plain and archived) joins the family once.
      if (!family.has(candidate.parent) || family.has(candidate.id)) continue;
      family.add(candidate.id);
      children.push(candidate);
      grew = true;
    }
  } while (grew);
  return children;
}

/**
 * Token usage of each turn, as { at, counters }: the difference of the cumulative totals. The first reading, and
 * a reading after the counter restarted (it can drop mid-session, for example on a resumed or compacted
 * thread), use `last_token_usage` instead: a subagent's counter can start from the context it inherited.
 */
function turnReadings(events) {
  const readings = [];
  let previous;
  for (const { type, payload, timestamp } of events) {
    const info = type === 'event_msg' && payload?.type === 'token_count' ? payload.info : null;
    const at = Date.parse(timestamp);
    if (!info?.total_token_usage || !Number.isFinite(at)) continue;
    const current = readCounters(info.total_token_usage);
    const restarted = previous && Object.keys(current).some(key => current[key] !== null && previous[key] !== null && current[key] < previous[key]);
    const last = readCounters(info.last_token_usage);
    readings.push({ at, counters: previous && !restarted ? delta(current, previous) : hasUsage(last) ? last : current });
    previous = current;
  }
  return readings;
}

const recordedIn = async (cwd, projectRoot) => typeof cwd === 'string' && relative(projectRoot, await realpath(cwd)) === '';

/**
 * Check that a session log belongs to this thread and project and, for each range { from, to },
 * collect the token usage of the turns inside it (`samples`) and the readings without usage (`missing`).
 */
async function readSamples(file, projectRoot, threadId, ranges) {
  const events = await readLogEvents(file);
  if (!events.length) throw new Error('The Codex session is empty.');
  const [{ type, payload }] = events;
  if (type !== 'session_meta' || payload?.id?.toLowerCase() !== threadId || !(await recordedIn(payload.cwd, projectRoot))) {
    throw new Error('The Codex session does not match this thread and destination project.');
  }
  assignReadings(turnReadings(events), ranges);
}

/** Lines and events of an import, which must be complete: a line that is not an event is an error. */
async function importedEvents(input) {
  const lines = logLines(input === '-' ? await streamText(process.stdin) : await readLogText(input));
  const events = lines.map(line => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error('Invalid JSONL usage stream. Supply only Codex JSONL output.');
    }
    if (!event || typeof event !== 'object') throw new Error('Invalid Codex event in the usage stream.');
    return event;
  });
  return { lines, events };
}

function requireThread(threadId) {
  if (typeof threadId !== 'string' || !threadId) throw new Error('The stream has no Codex thread identifier.');
  return threadId;
}

/** Usage record of one `codex exec --json` run, from its per-turn usage. */
function execUsage(source, { lines, events }) {
  const threads = events.filter(event => event.type === 'thread.started');
  if (threads.length > 1) throw new Error('Import each codex exec run separately.');
  const threadId = requireThread(threads[0]?.thread_id);
  const observed = [];
  let failed = false;
  let open = false;
  let missing = 0;
  for (const event of events) {
    if (event.type === 'turn.started') {
      if (open) missing++;
      open = true;
    } else if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      open = false;
      failed ||= event.type === 'turn.failed';
      const usage = readCounters(event.usage);
      if (hasUsage(usage)) observed.push(usage);
      else missing++;
    }
  }
  if (open) missing++;
  return {
    id: sha256(lines.map(line => `${line}\n`).join('')),
    source, thread_id: threadId,
    status: failed ? 'failed' : open ? 'interrupted' : observed.length ? 'completed' : 'unknown',
    samples_with_usage: observed.length,
    samples_without_usage: missing,
    tokens: totalUsage(observed),
    coverage: observed.length ? (missing ? 'partial' : 'reported') : 'unknown'
  };
}

/** Read a `codex exec --json` stream (`codex-exec`) or an interval of a session log (`codex-session`). */
async function collect(input, { source, from, to, projectRoot }) {
  if (source === 'codex-exec') {
    if (from || to) throw new Error('--from and --to apply only to codex-session logs.');
    return execUsage(source, await importedEvents(input));
  }
  const window = parseWindow(from, to);
  const { events } = await importedEvents(input);
  const session = events[0]?.type === 'session_meta' ? events[0].payload : null;
  if (!(await recordedIn(session?.cwd, projectRoot))) throw new Error('The selected Codex session was not recorded in this destination project.');
  const readings = turnReadings(events).filter(({ at }) => at >= window.from && at < window.to);
  return retrospectiveUsage(source, requireThread(session.id), window, readings.map(({ counters }) => counters));
}

export const codexUsage = {
  label: 'Codex',
  sources: ['codex-exec', 'codex-session'],
  validSession,
  currentSession: () => sessionFromEnvironment('CODEX_THREAD_ID'),
  findSessionLogs,
  childSessions,
  readSamples,
  collect
};
