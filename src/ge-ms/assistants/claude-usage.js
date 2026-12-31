import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import {
  assignReadings, directoryEntries, parseWindow, readLogEvents, retrospectiveUsage, sessionFromEnvironment, sessionLogPattern, validSession
} from '../usage/session-logs.js';
import { counter } from '../usage/usage-counters.js';

/**
 * Token usage from Claude Code. Each session is a transcript `<config>/projects/<project>/<session>.jsonl`
 * (the config folder is `CLAUDE_CONFIG_DIR` or `~/.claude`); its subagents write
 * `<project>/<session>/subagents/agent-<id>.jsonl` with the same `sessionId`. The current session is
 * `CLAUDE_CODE_SESSION_ID`. Every line carries `sessionId`, `timestamp` and usually `cwd`. One API response is
 * split into one `assistant` line per content block, all with the same `message.id` and the same `usage`,
 * so usage is counted once per message.
 */
const projectsRoot = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

/**
 * Anthropic counters in the GE-MS fields: `input_tokens` excludes cache reads and writes, so the total input
 * adds them; thinking tokens are part of `output_tokens` and reported in `output_tokens_details`.
 */
function claudeCounters(usage) {
  const input = counter(usage.input_tokens);
  const read = counter(usage.cache_read_input_tokens);
  const write = counter(usage.cache_creation_input_tokens);
  return {
    input_tokens: input === null ? null : input + (read ?? 0) + (write ?? 0),
    cached_input_tokens: read,
    output_tokens: counter(usage.output_tokens),
    reasoning_output_tokens: counter(usage.output_tokens_details?.thinking_tokens),
    cache_write_input_tokens: write
  };
}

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
  const folder = join(dirname(file), basename(file).replace(sessionLogPattern, ''), 'subagents');
  const agents = (await directoryEntries(folder)).filter(entry => entry.isFile() && sessionLogPattern.test(entry.name));
  return [file, ...agents.map(entry => join(folder, entry.name)).sort()];
}

/** Check the session and project, then return each API response once: { at, counters }. */
async function responses(file, projectRoot, sessionId) {
  const files = await transcriptFiles(file);
  const main = await readLogEvents(file);
  const identified = main.find(event => typeof event.sessionId === 'string')?.sessionId.toLowerCase();
  const located = main.find(event => typeof event.cwd === 'string');
  if (!identified || (sessionId && identified !== sessionId) || !located || relative(projectRoot, await realpath(located.cwd)) !== '') {
    throw new Error('The Claude Code session does not match this session and destination project.');
  }
  const seen = new Set();
  const readings = [];
  for (const path of files) {
    for (const event of path === file ? main : await readLogEvents(path)) {
      const message = event.type === 'assistant' ? event.message : null;
      if (!message?.usage || message.model === '<synthetic>') continue;
      const key = message.id ?? event.requestId ?? event.uuid;
      if (seen.has(key)) continue;
      seen.add(key);
      const at = Date.parse(event.timestamp);
      if (Number.isFinite(at)) readings.push({ at, counters: claudeCounters(message.usage) });
    }
  }
  return { sessionId: identified, readings };
}

/** For each range { from, to }, collect the usage of the responses inside it, subagents included. */
async function readSamples(file, projectRoot, sessionId, ranges) {
  assignReadings((await responses(file, projectRoot, sessionId)).readings, ranges);
}

/** Read an interval of a session transcript and its subagents (`claude-session`). */
async function collect(input, { source, from, to, projectRoot }) {
  if (input === '-') throw new Error('Give the session transcript file: its subagents are read from the folder next to it.');
  const window = parseWindow(from, to);
  const { sessionId, readings } = await responses(input, projectRoot, null);
  return retrospectiveUsage(source, sessionId, window, readings.filter(({ at }) => at >= window.from && at < window.to).map(({ counters }) => counters));
}

export const claudeUsage = {
  label: 'Claude Code',
  sources: ['claude-session'],
  validSession,
  currentSession: () => sessionFromEnvironment('CLAUDE_CODE_SESSION_ID'),
  findSessionLogs,
  readSamples,
  collect
};
