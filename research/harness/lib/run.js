import { appendFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { homedir, platform, release } from 'node:os';
import { join, relative, sep } from 'node:path';
import { prepareGems } from './ge-ms-version.js';
import { observe } from './ge-ms-probe.js';
import { compareManifests, contentMetrics, godotReferences, readHistory, summarizeHistory, summarizeTurns, sweepClaudeSessions, sweepCodexSessions } from './metrics.js';
import { runOracle } from './oracle.js';
import { decide, initialMessage, setupFacts } from './policy.js';
import { childEnvironment, runProcess } from './process.js';
import { createRunner } from './runners/index.js';
import { totalTokens } from './runners/usage.js';
import { harnessRepository } from './spec.js';
import { destinationDiff, hashTree, prepareWorkspace, targetCaches } from './workspace.js';

const runId = repetition => `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-r${repetition}`;

/** Recorded state plus the files in the output folder: a turn that changes neither made no progress. */
async function progressMark(targetDir, outputFolder, sequence) {
  const root = join(targetDir, outputFolder);
  const parts = [`seq:${sequence}`];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const info = await stat(path);
        parts.push(`${relative(root, path)}:${info.size}:${info.mtimeMs}`);
      }
    }
  }
  await walk(root);
  return parts.sort().join('|');
}

async function environmentRecord(spec, gemsBuild, runner) {
  const harness = await runProcess('git', ['-C', harnessRepository, 'rev-parse', 'HEAD']);
  const engines = [];
  for (const probe of spec.engineProbes) {
    const result = await runProcess(probe.command[0], probe.command.slice(1), { env: childEnvironment(), timeoutMs: 60000 });
    engines.push({ name: probe.name, command: probe.command, exit_code: result.exitCode, output: (result.stdout || result.stderr || result.error || '').trim().slice(0, 500) });
  }
  return {
    os: `${platform()} ${release()}`,
    node: process.version,
    harness_sha: harness.exitCode === 0 ? harness.stdout.trim() : null,
    gems: { source: gemsBuild.source, ref: gemsBuild.ref, sha: gemsBuild.sha, dirty: gemsBuild.dirty },
    agent: {
      runtime: spec.agent.runtime, command: spec.agent.command, version: await runner.version(),
      model: spec.agent.model, effort: spec.agent.effort, sandbox: spec.agent.sandbox, permission_mode: spec.agent.permissionMode
    },
    engines
  };
}

function stopReason({ decision, turns, startedAt, spec, tokens, stalled }) {
  if (decision.stop) return decision.reason;
  if (turns >= spec.budget.maxTurns) return 'budget-turns';
  if (Date.now() - startedAt >= spec.budget.maxMinutes * 60000) return 'budget-time';
  if (spec.budget.maxTotalTokens && tokens >= spec.budget.maxTotalTokens) return 'budget-tokens';
  if (stalled >= spec.policy.maxStalledTurns) return 'stalled';
  return null;
}

/** Run one repetition of an experiment and write run.json, turns.jsonl and the agent logs to its folder. */
export async function runOnce(spec, repetition, { log = console.log, prepareOnly = false, campaign = null } = {}) {
  const id = runId(repetition);
  const runDir = join(spec.outputDir, spec.id, id);
  const logsDir = join(runDir, 'agent-logs');
  await mkdir(logsDir, { recursive: true });
  const gemsBuild = await prepareGems(spec.gems, join(spec.outputDir, '.gems-cache'));
  log(`[${id}] GE-MS ${gemsBuild.sha ?? gemsBuild.root}${gemsBuild.dirty ? ' (dirty)' : ''}`);
  const workspace = await prepareWorkspace(spec, gemsBuild, runDir);
  const { targetDir, sourceDir, outputFolder } = workspace;
  const runner = createRunner(spec, { entry: gemsBuild.entry, sourceDir, outputFolder });
  const environment = await environmentRecord(spec, gemsBuild, runner);
  const record = {
    schema_version: 1, run_id: id, repetition, campaign,
    experiment: { id: spec.id, label: spec.label, spec_file: spec.file, spec_digest: spec.digest, game: spec.game },
    route: { source: `${spec.source.engine} ${spec.source.version}`, target: `${spec.target.engine} ${spec.target.version}`, platform: spec.target.platform },
    environment, workspace: { run_dir: runDir, target: targetDir, source: sourceDir, baseline_commit: workspace.baseline }
  };
  if (prepareOnly) {
    await writeFile(join(runDir, 'run.json'), `${JSON.stringify({ ...record, outcome: { reason: 'prepared-only' } }, null, 2)}\n`);
    return record;
  }

  const facts = setupFacts(spec, relative(targetDir, sourceDir).split(sep).join('/'));
  const context = { facts, retriesUsed: 0 };
  const turnsFile = join(runDir, 'turns.jsonl');
  const turns = [];
  const startedAt = Date.now();
  let next = initialMessage(spec.policy, facts);
  let session = null;
  let observation = await observe({ entry: gemsBuild.entry, cwd: targetDir, outputFolder });
  let mark = await progressMark(targetDir, outputFolder, observation.sequence);
  let tokens = 0;
  let stalled = 0;
  let reason = null;

  while (!reason) {
    const number = turns.length + 1;
    const before = observation;
    const started = new Date();
    log(`[${id}] turn ${number} · ${before.state?.phase ?? '?'} · ${next.rule}`);
    const result = await runner.turn({
      cwd: targetDir, prompt: next.message, session,
      logFile: join(logsDir, `turn-${String(number).padStart(3, '0')}.jsonl`),
      timeoutMs: spec.budget.turnTimeoutMinutes * 60000
    });
    session = result.session ?? session;
    if (next.rule === 'authorize-retry') context.retriesUsed++;
    observation = await observe({ entry: gemsBuild.entry, cwd: targetDir, outputFolder });
    const nextMark = await progressMark(targetDir, outputFolder, observation.sequence);
    stalled = nextMark === mark ? stalled + 1 : 0;
    mark = nextMark;
    tokens += totalTokens(result.usage) ?? 0;
    const turn = {
      turn: number, started_at: started.toISOString(), duration_ms: result.durationMs, rule: next.rule, message: next.message,
      phase_before: before.state?.phase ?? null, phase_after: observation.state?.phase ?? null,
      sequence_before: before.sequence, sequence_after: observation.sequence, progressed: stalled === 0,
      session, exit_code: result.exitCode, timed_out: result.timedOut, error: result.error,
      usage: result.usage, cost_usd: result.cost_usd, text: result.text
    };
    turns.push(turn);
    await appendFile(turnsFile, `${JSON.stringify(turn)}\n`);
    if (!result.session && result.error) {
      reason = 'agent-error';
      break;
    }
    const decision = decide(observation, context, spec.policy);
    reason = stopReason({ decision, turns: turns.length, startedAt, spec, tokens, stalled });
    if (!reason) next = decision;
  }

  const finishedAt = Date.now();
  const history = await readHistory(targetDir);
  const unmeasured = [...targetCaches(spec.target.engine), outputFolder];
  const finalFiles = await hashTree(targetDir, unmeasured);
  const sourceAfter = await hashTree(sourceDir, spec.source.exclude);
  const tokensRecord = { turns: summarizeTurns(turns) };
  if (spec.agent.runtime === 'codex') {
    const codexHome = spec.agent.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
    tokensRecord.codex_sessions = await sweepCodexSessions({ codexHome, cwd: targetDir, since: startedAt });
  }
  if (spec.agent.runtime === 'claude') {
    const claudeHome = spec.agent.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
    tokensRecord.claude_sessions = await sweepClaudeSessions({ claudeHome, cwd: targetDir, since: startedAt });
  }
  const historySummary = summarizeHistory(history);
  Object.assign(record, {
    started_at: new Date(startedAt).toISOString(), finished_at: new Date(finishedAt).toISOString(), wall_ms: finishedAt - startedAt,
    outcome: { reason, completed: reason === 'completed', final_phase: historySummary.final_phase },
    tokens: tokensRecord,
    process: historySummary,
    content: contentMetrics({
      sourceManifest: workspace.sourceManifest, baselineFiles: workspace.baselineFiles, finalFiles, mediaExtensions: spec.mediaExtensions,
      references: spec.target.engine === 'godot-4' ? await godotReferences(targetDir, unmeasured) : null
    }),
    source_integrity: compareManifests(workspace.sourceManifest, sourceAfter),
    destination: await destinationDiff(targetDir, workspace.baseline, outputFolder)
  });
  // The oracle runs after the destination is measured, so its trace and engine caches stay out of the content metrics.
  if (spec.oracle && record.outcome.completed) {
    record.oracle = await runOracle(spec.oracle, { targetDir }).catch(error => ({ agreement: null, error: error.message }));
    await writeFile(join(runDir, 'oracle.json'), `${JSON.stringify(record.oracle, null, 2)}\n`);
    log(`[${id}] oracle agreement ${record.oracle.agreement ?? '—'}${record.oracle.error ? ` (${record.oracle.error})` : ''}`);
  }
  await writeFile(join(runDir, 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
  log(`[${id}] ${reason} · ${turns.length} turns · ${Math.round(record.wall_ms / 1000)} s · ${runDir}`);
  return record;
}

export async function runExperiment(spec, { repetitions = spec.repetitions, ...options } = {}) {
  const records = [];
  for (let repetition = 1; repetition <= repetitions; repetition++) records.push(await runOnce(spec, repetition, options));
  return records;
}
