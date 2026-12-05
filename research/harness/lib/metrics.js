import { createReadStream } from 'node:fs';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fromCodex, sumUsage, totalTokens } from './runners/usage.js';

const windows = process.platform === 'win32';

export async function readHistory(targetDir) {
  const directory = join(targetDir, '_gems', '_state', 'history');
  let names = [];
  try {
    names = (await readdir(directory)).filter(name => /^\d{12}\.json$/.test(name)).sort();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return Promise.all(names.map(async name => JSON.parse(await readFile(join(directory, name), 'utf8'))));
}

const increment = (object, key) => {
  object[key] = (object[key] ?? 0) + 1;
};

/** Process measures derived from the GEMS event history. Unknown event types are ignored. */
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
    // Reported by GEMS at the handoff to verification (Phase 3 and 4 builds); null for older builds.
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
 * GEMS checks on purpose: the instrument must not reuse the code under evaluation.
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

async function readSession(file, targets) {
  const input = createReadStream(file);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let meta = null;
  let model = null;
  let effort = null;
  let usage = null;
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (!meta) {
        const first = JSON.parse(line);
        if (first.type !== 'session_meta' || typeof first.payload?.cwd !== 'string' || !targets.has(comparable(first.payload.cwd))) return null;
        meta = first.payload;
        continue;
      }
      if (!model && line.includes('"turn_context"')) {
        const event = JSON.parse(line);
        model = event.payload?.model ?? null;
        effort = event.payload?.effort ?? null;
      }
      if (line.includes('"token_count"')) {
        const event = JSON.parse(line);
        if (event.payload?.info?.total_token_usage) usage = fromCodex(event.payload.info.total_token_usage);
      }
    }
  } catch {
    return null;
  } finally {
    lines.close();
    input.destroy();
  }
  if (!meta) return null;
  return { id: meta.id, thread_source: meta.thread_source ?? null, originator: meta.originator ?? null, cli_version: meta.cli_version ?? null, model, effort, usage };
}

/**
 * Codex records every session, including subagent sessions, under CODEX_HOME/sessions. Each run has its
 * own destination directory, so the sessions recorded there during the run are exactly the run's sessions.
 */
export async function sweepCodexSessions({ codexHome, cwd, since }) {
  const targets = new Set([comparable(cwd)]);
  try {
    targets.add(comparable(await realpath(cwd)));
  } catch {
    // The comparable path above is enough when the directory cannot be resolved.
  }
  const first = new Date(since - 24 * 3600 * 1000);
  const day = (year, month, date) => new Date(Date.UTC(Number(year), Number(month) - 1, Number(date) + 1));
  const sessions = [];
  const root = join(codexHome, 'sessions');
  const list = async path => readdir(path).catch(() => []);
  for (const year of (await list(root)).filter(name => /^\d{4}$/.test(name))) {
    for (const month of (await list(join(root, year))).filter(name => /^\d{2}$/.test(name))) {
      for (const date of (await list(join(root, year, month))).filter(name => /^\d{2}$/.test(name))) {
        if (day(year, month, date) < first) continue;
        const directory = join(root, year, month, date);
        for (const name of (await list(directory)).filter(file => /^rollout-.*\.jsonl$/.test(file))) {
          const file = join(directory, name);
          if ((await stat(file)).mtimeMs < since) continue;
          const session = await readSession(file, targets);
          if (session) sessions.push(session);
        }
      }
    }
  }
  const usage = sumUsage(sessions.map(session => session.usage));
  return { sessions, usage, total_tokens: totalTokens(usage) };
}
