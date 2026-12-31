import { spawnSync } from 'node:child_process';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import zlib from 'node:zlib';
import { fromClaude, fromCodex, sumUsage, totalTokens } from './runners/usage.js';
import { installFolders } from './workspace.js';

const windows = process.platform === 'win32';

export async function readHistory(targetDir) {
  for (const folder of installFolders) {
    const directory = join(targetDir, folder, '_state', 'history');
    try {
      const names = (await readdir(directory)).filter(name => /^\d{12}\.json$/.test(name)).sort();
      return await Promise.all(names.map(async name => JSON.parse(await readFile(join(directory, name), 'utf8'))));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return [];
}

const increment = (object, key) => {
  object[key] = (object[key] ?? 0) + 1;
};

/** Process measures derived from the GE-MS event history. Unknown event types are ignored. */
export function summarizeHistory(entries) {
  const of = type => entries.filter(entry => entry.type === type);
  const attemptsByUnit = {};
  for (const entry of of('attempt-started')) increment(attemptsByUnit, entry.attempt?.unit_id ?? 'unknown');
  const failureActions = {};
  let passed = 0;
  let failed = 0;
  for (const entry of of('attempt-finished')) {
    if (entry.attempt?.status === 'passed') passed++;
    else {
      failed++;
      increment(failureActions, entry.attempt?.failure?.action ?? 'unspecified');
    }
  }
  const checkFailures = {};
  const checks = of('technical-check-finished').map(entry => entry.check ?? {});
  for (const check of checks.filter(item => item.outcome !== 'passed')) increment(checkFailures, check.failure_kind ?? 'exit-code');

  const phaseTime = {};
  let phaseStart = entries[0] ? Date.parse(entries[0].timestamp) : null;
  for (const entry of entries) {
    if (entry.type !== 'phase-advanced' && entry.type !== 'replanned') continue;
    const at = Date.parse(entry.timestamp);
    phaseTime[entry.phase] = (phaseTime[entry.phase] ?? 0) + (at - phaseStart);
    phaseStart = at;
  }
  const last = entries.at(-1);
  if (last && last.state?.phase !== 'complete') {
    phaseTime[last.state.phase] = (phaseTime[last.state.phase] ?? 0) + (Date.parse(last.timestamp) - phaseStart);
  }
  return {
    events: entries.length,
    final_phase: last?.state?.phase ?? null,
    phase_transitions: of('phase-advanced').length,
    advance_blocked: of('advance-blocked').length,
    plan_approvals: of('plan-approved').length,
    replans: of('replanned').length,
    replan_reasons: of('replanned').map(entry => entry.reason),
    attempts_started: of('attempt-started').length,
    attempts_by_unit: attemptsByUnit,
    attempts_passed: passed,
    attempts_failed: failed,
    attempts_abandoned: of('attempt-abandoned').length,
    failure_actions: failureActions,
    check_runs: checks.length,
    check_failures: checkFailures,
    repair_blocks: entries.filter(entry => entry.repair_block).length,
    environment_checks: of('environment-checked').length,
    environment_checks_failed: of('environment-checked').filter(entry => entry.check?.passed === false).length,
    environment_blocks: entries.filter(entry => entry.type === 'attempt-finished' && entry.environment_block).length,
    quick_checks: of('quick-check').length,
    quick_check_failures: of('quick-check').filter(entry => entry.passed === false).length,
    smoke_runs: checks.filter(check => check.kind === 'playable-observation').length,
    smoke_failures: checks.filter(check => check.kind === 'playable-observation' && check.outcome !== 'passed').length,
    retry_authorizations: of('repair-retry-authorized').length,
    validation_approvals: of('final-validation-approved').length,
    verification_submissions: of('verification-submitted').length,
    // Reported by GE-MS at the handoff to verification (Phase 3 and 4 builds); null for older builds.
    gems_content_arr: of('phase-advanced').findLast(entry => entry.content_report)?.content_report.arr ?? null,
    gems_symbol_coverage: of('phase-advanced').findLast(entry => entry.coverage_report)?.coverage_report.ratio ?? null,
    phase_time_ms: phaseTime
  };
}

/** Token use, time and developer replies per phase, attributed to the phase in force when each turn began. */
export function summarizeTurns(turns) {
  const byPhase = {};
  const byRule = {};
  for (const turn of turns) {
    const phase = turn.phase_before ?? 'unknown';
    byPhase[phase] ??= { turns: 0, wall_ms: 0, usages: [] };
    byPhase[phase].turns++;
    byPhase[phase].wall_ms += turn.duration_ms;
    byPhase[phase].usages.push(turn.usage);
    increment(byRule, turn.rule);
  }
  const usage = sumUsage(turns.map(turn => turn.usage));
  const costs = turns.map(turn => turn.cost_usd).filter(Number.isFinite);
  return {
    count: turns.length,
    without_usage: turns.filter(turn => !turn.usage).length,
    agent_errors: turns.filter(turn => turn.error).length,
    timeouts: turns.filter(turn => turn.timed_out).length,
    by_rule: byRule,
    usage, total_tokens: totalTokens(usage),
    cost_usd: costs.length === turns.length && costs.length ? costs.reduce((sum, cost) => sum + cost, 0) : null,
    by_phase: Object.fromEntries(Object.entries(byPhase).map(([phase, item]) => {
      const phaseUsage = sumUsage(item.usages);
      return [phase, { turns: item.turns, wall_ms: item.wall_ms, usage: phaseUsage, total_tokens: totalTokens(phaseUsage) }];
    }))
  };
}

export function compareManifests(before, after) {
  return {
    changed: Object.keys(before).filter(path => path in after && after[path] !== before[path]),
    added: Object.keys(after).filter(path => !(path in before)),
    removed: Object.keys(before).filter(path => !(path in after))
  };
}

/**
 * Engine-independent content measures. A source media file counts as reused when a byte-identical copy
 * exists in the destination. Media in the destination that is neither in the template nor identical to a
 * source file counts as new. Native imports (for example Unreal .uasset) are not byte-identical, so read
 * these numbers per route.
 */
export function contentMetrics({ sourceManifest, baselineFiles, finalFiles, mediaExtensions, references = null }) {
  const media = path => mediaExtensions.includes(extname(path).toLowerCase());
  const sourceMedia = Object.entries(sourceManifest).filter(([path]) => media(path));
  const sourceHashes = new Set(sourceMedia.map(([, digest]) => digest));
  const finalHashes = new Set(Object.entries(finalFiles).filter(([path]) => media(path)).map(([, digest]) => digest));
  const reused = sourceMedia.filter(([, digest]) => finalHashes.has(digest)).map(([path]) => path);
  const created = Object.entries(finalFiles)
    .filter(([path, digest]) => media(path) && baselineFiles[path] !== digest && !sourceHashes.has(digest))
    .map(([path]) => path);
  return {
    source_media: sourceMedia.length,
    reused_byte_identical: reused.length,
    arr_bytes: sourceMedia.length ? reused.length / sourceMedia.length : null,
    not_reused: sourceMedia.map(([path]) => path).filter(path => !reused.includes(path)),
    new_media: created.length,
    new_media_paths: created,
    ...(references && boundMetrics(sourceMedia, finalFiles, media, references))
  };
}

/** Reused originals whose destination copy is referenced by a scene, resource, script or the project. */
function boundMetrics(sourceMedia, finalFiles, media, references) {
  const copies = new Map();
  for (const [path, digest] of Object.entries(finalFiles).filter(([path]) => media(path))) {
    copies.set(digest, [...(copies.get(digest) ?? []), path]);
  }
  const bound = sourceMedia.filter(([, digest]) => (copies.get(digest) ?? []).some(path => references.has(path))).map(([path]) => path);
  return { bound_reused: bound.length, arr_bound: sourceMedia.length ? bound.length / sourceMedia.length : null };
}

/**
 * Godot paths referenced by res:// in scenes, resources, scripts and project settings. Independent of the
 * GE-MS checks on purpose: the instrument must not reuse the code under evaluation.
 */
export async function godotReferences(targetDir, exclude) {
  const references = new Set();
  const names = new Set(exclude);
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (names.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (/\.(?:tscn|tres|gd|cs|godot)$/i.test(entry.name)) {
        for (const match of (await readFile(path, 'utf8')).matchAll(/res:\/\/([^"'\s:]+)/g)) references.add(match[1]);
      }
    }
  }
  await visit(targetDir);
  return references;
}

const comparable = path => {
  const plain = resolve(path.replace(/^\\\\\?\\/, ''));
  return windows ? plain.toLowerCase() : plain;
};

/** The run's destination as a session log may record it: as given, or resolved through links. */
async function destinationPaths(cwd) {
  return new Set([comparable(cwd), comparable(await realpath(cwd).catch(() => cwd))]);
}

function sessionTotals(sessions) {
  const usage = sumUsage(sessions.map(session => session.usage));
  return { sessions, usage, total_tokens: totalTokens(usage) };
}

/** JSON lines of a session log, plain or compressed with zstd once archived (`.jsonl.zst`). */
async function logEvents(file) {
  const bytes = await readFile(file);
  let text;
  if (!/\.zst$/i.test(file)) text = bytes.toString('utf8');
  else if (typeof zlib.zstdDecompressSync === 'function') text = zlib.zstdDecompressSync(bytes).toString('utf8');
  else {
    const result = spawnSync('zstd', ['-dc', file], { maxBuffer: 1024 * 1024 * 1024, windowsHide: true });
    if (result.status !== 0) throw new Error(`${file} is compressed (.zst): run the harness with Node.js 22.15 or newer, or install zstd.`);
    text = result.stdout.toString('utf8');
  }
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // A line cut by a running session is skipped.
    }
  }
  return events;
}

/** Field-by-field difference of two normalized usage records. */
function usageDelta(after, before) {
  return Object.fromEntries(Object.keys(after).map(field => [field,
    after[field] === null || before[field] === null ? null : after[field] - before[field]]));
}

/**
 * One Codex session: the sum of its turns. A turn is the growth of the cumulative total, except for the first
 * reading and a reading after the counter restarted mid-session, which use `last_token_usage`: a subagent's
 * counter can start from the context it inherited, which the parent already counts.
 */
async function readSession(file, targets) {
  let events;
  try {
    events = await logEvents(file);
  } catch {
    return null;
  }
  const meta = events[0]?.type === 'session_meta' ? events[0].payload : null;
  if (typeof meta?.cwd !== 'string' || !targets.has(comparable(meta.cwd))) return null;
  const context = events.find(event => event.type === 'turn_context');
  const counts = events.filter(event => event.payload?.type === 'token_count' && event.payload.info?.total_token_usage);
  let usage = null;
  if (counts.length) {
    const turns = [];
    let previous = null;
    for (const { payload: { info } } of counts) {
      const current = fromCodex(info.total_token_usage);
      const restarted = previous && Object.keys(current).some(field => current[field] !== null && previous[field] !== null && current[field] < previous[field]);
      turns.push(previous && !restarted ? usageDelta(current, previous) : fromCodex(info.last_token_usage ?? info.total_token_usage));
      previous = current;
    }
    usage = sumUsage(turns);
  }
  return {
    id: meta.id, parent_thread_id: meta.parent_thread_id ?? null, thread_source: meta.thread_source ?? null,
    originator: meta.originator ?? null, cli_version: meta.cli_version ?? null,
    model: context?.payload?.model ?? null, effort: context?.payload?.effort ?? null, usage
  };
}

/**
 * Codex records every session, including subagent sessions, under CODEX_HOME/sessions. Each run has its
 * own destination directory, so the sessions recorded there during the run are exactly the run's sessions.
 */
export async function sweepCodexSessions({ codexHome, cwd, since }) {
  const targets = await destinationPaths(cwd);
  const first = new Date(since - 24 * 3600 * 1000);
  const day = (year, month, date) => new Date(Date.UTC(Number(year), Number(month) - 1, Number(date) + 1));
  const sessions = new Map();
  const root = join(codexHome, 'sessions');
  const list = async path => readdir(path).catch(() => []);
  for (const year of (await list(root)).filter(name => /^\d{4}$/.test(name))) {
    for (const month of (await list(join(root, year))).filter(name => /^\d{2}$/.test(name))) {
      for (const date of (await list(join(root, year, month))).filter(name => /^\d{2}$/.test(name))) {
        if (day(year, month, date) < first) continue;
        const directory = join(root, year, month, date);
        for (const name of (await list(directory)).filter(file => /^rollout-.*\.jsonl(?:\.zst)?$/.test(file))) {
          const file = join(directory, name);
          if ((await stat(file)).mtimeMs < since) continue;
          const session = await readSession(file, targets);
          // Keyed by session: one can have two logs, plain and archived.
          if (session) sessions.set(session.id, session);
        }
      }
    }
  }
  return sessionTotals([...sessions.values()]);
}

/**
 * Claude Code writes each session to `<config>/projects/<project>/<session>.jsonl` and its subagents to
 * `<project>/<session>/subagents/agent-<id>.jsonl`. One API response appears once per content block with the
 * same `message.id` and usage, so each response is counted once. The sessions of the run are the transcripts
 * written since the run started whose `cwd` is the run's destination.
 */
export async function sweepClaudeSessions({ claudeHome, cwd, since }) {
  const targets = await destinationPaths(cwd);
  const root = join(claudeHome, 'projects');
  const list = async path => readdir(path, { withFileTypes: true }).catch(() => []);
  const sessions = [];
  for (const project of (await list(root)).filter(entry => entry.isDirectory())) {
    const folder = join(root, project.name);
    for (const transcript of (await list(folder)).filter(entry => entry.isFile() && entry.name.endsWith('.jsonl'))) {
      const file = join(folder, transcript.name);
      if ((await stat(file)).mtimeMs < since) continue;
      const main = await logEvents(file).catch(() => []);
      const located = main.find(event => typeof event.cwd === 'string');
      if (!located || !targets.has(comparable(located.cwd))) continue;
      const id = transcript.name.slice(0, -'.jsonl'.length);
      const agents = join(folder, id, 'subagents');
      const agentFiles = (await list(agents)).filter(entry => entry.isFile() && entry.name.endsWith('.jsonl')).map(entry => join(agents, entry.name));
      const seen = new Set();
      const responses = [];
      let model = null;
      for (const events of [main, ...await Promise.all(agentFiles.map(path => logEvents(path).catch(() => [])))]) {
        for (const event of events) {
          const message = event.type === 'assistant' ? event.message : null;
          if (!message?.usage || message.model === '<synthetic>' || Date.parse(event.timestamp) < since) continue;
          const key = message.id ?? event.requestId ?? event.uuid;
          if (seen.has(key)) continue;
          seen.add(key);
          model ??= message.model ?? null;
          responses.push(fromClaude(message.usage));
        }
      }
      sessions.push({ id, subagents: agentFiles.length, responses: responses.length, model, usage: sumUsage(responses) });
    }
  }
  return sessionTotals(sessions);
}
