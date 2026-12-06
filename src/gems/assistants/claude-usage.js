import { createHash } from 'node:crypto';
import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { readLogEvents, sessionLogPattern } from '../session-logs.js';
import { counter, hasUsage, totalUsage } from '../usage-counters.js';

/**
 * Token usage from Claude Code. Each session is a transcript `<config>/projects/<project>/<session>.jsonl`
 * (the config folder is `CLAUDE_CONFIG_DIR` or `~/.claude`); its subagents write
 * `<project>/<session>/subagents/agent-<id>.jsonl` with the same `sessionId`. The current session is
 * `CLAUDE_CODE_SESSION_ID`. Every line carries `sessionId`, `timestamp` and usually `cwd`. One API response is
 * split into one `assistant` line per content block, all with the same `message.id` and the same `usage`,
 * so usage is counted once per message.
 */

const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const sessionPattern = new RegExp(`^${uuid}$`);
const digest = text => createHash('sha256').update(text).digest('hex');
const projectsRoot = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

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

/**
 * Anthropic counters in the GEMS fields: `input_tokens` excludes cache reads and writes, so the total input
 * adds them; thinking tokens are part of `output_tokens` and reported in `output_tokens_details`.
 */
export function claudeCounters(usage) {
  const input = counter(usage?.input_tokens);
  const read = counter(usage?.cache_read_input_tokens) ?? 0;
  const write = counter(usage?.cache_creation_input_tokens) ?? 0;
  return {
    input_tokens: input === null ? null : input + read + write,
    cached_input_tokens: counter(usage?.cache_read_input_tokens),
    output_tokens: counter(usage?.output_tokens),
    reasoning_output_tokens: counter(usage?.output_tokens_details?.thinking_tokens),
    cache_write_input_tokens: counter(usage?.cache_creation_input_tokens)
  };
}

/** The transcripts of the given sessions, by session ID. */
async function findSessionLogs(ids, root = projectsRoot()) {
  const wanted = new Set(ids);
  const logs = new Map();
  if (!wanted.size) return logs;
  for (const project of await directoryEntries(root)) {
    if (!project.isDirectory()) continue;
    for (const entry of await directoryEntries(join(root, project.name))) {
      const id = entry.isFile() && entry.name.endsWith('.jsonl') ? entry.name.slice(0, -'.jsonl'.length).toLowerCase() : null;
      if (wanted.has(id)) logs.set(id, join(root, project.name, entry.name));
    }
  }
  return logs;
}

/** The session transcript followed by its subagents' transcripts. */
async function transcriptFiles(file) {
  const session = basename(file).replace(sessionLogPattern, '');
  const folder = join(dirname(file), session, 'subagents');
  const agents = (await directoryEntries(folder)).filter(entry => entry.isFile() && sessionLogPattern.test(entry.name));
  return [file, ...agents.map(entry => join(folder, entry.name)).sort()];
}

/** Check the session and project, then return each API response once: { at, counters }. */
async function responses(file, projectRoot, sessionId) {
  const files = await transcriptFiles(file);
  const main = await readLogEvents(files[0]);
  const identified = main.find(event => typeof event.sessionId === 'string');
  const located = main.find(event => typeof event.cwd === 'string');
  if (!identified || (sessionId && identified.sessionId.toLowerCase() !== sessionId) ||
      !located || relative(projectRoot, await realpath(located.cwd)) !== '') {
    throw new Error('The Claude Code session does not match this session and destination project.');
  }
  const seen = new Set();
  const found = [];
  for (const [index, path] of files.entries()) {
    for (const event of index === 0 ? main : await readLogEvents(path)) {
      const message = event.type === 'assistant' ? event.message : null;
      if (!message?.usage || message.model === '<synthetic>') continue;
      const key = message.id ?? event.requestId ?? event.uuid;
      if (seen.has(key)) continue;
      seen.add(key);
      const at = Date.parse(event.timestamp);
      if (Number.isFinite(at)) found.push({ at, counters: claudeCounters(message.usage) });
    }
  }
  return { sessionId: identified.sessionId.toLowerCase(), subagents: files.length - 1, found };
}

/** For each range { from, to }, collect the usage of the responses inside it, subagents included. */
async function readSamples(file, projectRoot, sessionId, ranges) {
  const { found } = await responses(file, projectRoot, sessionId);
  for (const { at, counters } of found) {
    const range = ranges.find(item => item.from <= at && at < item.to);
    if (!range) continue;
    if (hasUsage(counters)) range.samples.push(counters);
    else range.missing++;
  }
}

/** Read an interval of a session transcript and its subagents (`claude-session`). */
async function collect(input, { source, from, to, projectRoot }) {
  if (input === '-') throw new Error('Give the session transcript file: its subagents are read from the folder next to it.');
  const start = parseTime(from);
  const end = parseTime(to);
  if (start >= end) throw new Error('--from must precede --to.');
  const { sessionId, found } = await responses(input, projectRoot, null);
  const inside = found.filter(({ at }) => at >= start && at < end);
  const observed = inside.map(({ counters }) => counters).filter(hasUsage);
  return {
    id: digest(`session:${sessionId}:${start}:${end}`),
    source, thread_id: sessionId,
    window: { from: new Date(start).toISOString(), to: new Date(end).toISOString() },
    status: 'retrospective',
    samples_with_usage: observed.length,
    samples_without_usage: inside.length - observed.length,
    tokens: totalUsage(observed),
    coverage: observed.length ? 'partial' : 'unknown'
  };
}

export const claudeUsage = {
  label: 'Claude Code',
  sources: ['claude-session'],
  validSession: id => sessionPattern.test(id ?? ''),
  currentSession: () => {
    const id = process.env.CLAUDE_CODE_SESSION_ID?.toLowerCase();
    return sessionPattern.test(id ?? '') ? id : null;
  },
  findSessionLogs,
  readSamples,
  collect
};
