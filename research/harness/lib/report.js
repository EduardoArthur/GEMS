import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readHistory, summarizeHistory } from './metrics.js';

export async function findRuns(root) {
  const runs = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith('.') || ['source', 'target', 'agent-logs'].includes(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name === 'run.json') {
        const record = JSON.parse(await readFile(path, 'utf8'));
        if (record.schema_version !== 1 || !record.outcome || record.outcome.reason === 'prepared-only') continue;
        // Process measures are recomputed from the preserved GEMS history, so new metric definitions apply to old runs.
        const history = record.workspace?.target ? await readHistory(record.workspace.target).catch(() => []) : [];
        if (history.length) record.process = summarizeHistory(history);
        // oracle.json is also written by `gems-harness oracle --attach`, so a later comparison replaces the recorded one.
        const oracle = await readFile(join(directory, 'oracle.json'), 'utf8').then(JSON.parse, () => null);
        if (oracle) record.oracle = oracle;
        runs.push(record);
      }
    }
  }
  await walk(root);
  return runs.sort((a, b) => a.run_id.localeCompare(b.run_id));
}

/** Preferred token source: the session sweep (Codex or Claude Code) includes subagents; otherwise the per-turn streams. */
export function runTokens(run) {
  for (const [key, source] of [['codex_sessions', 'codex-sessions'], ['claude_sessions', 'claude-sessions']]) {
    const sweep = run.tokens?.[key];
    if (sweep?.sessions?.length && sweep.total_tokens !== null) return { source, usage: sweep.usage, total: sweep.total_tokens };
  }
  const turns = run.tokens?.turns;
  return { source: 'agent-stream', usage: turns?.usage ?? {}, total: turns?.total_tokens ?? null };
}

export const columns = [
  ['experiment', run => run.experiment.id], ['label', run => run.experiment.label], ['run_id', run => run.run_id],
  ['game', run => run.experiment.game], ['source', run => run.route.source], ['target', run => run.route.target],
  ['gems_sha', run => run.environment.gems.sha], ['gems_dirty', run => run.environment.gems.dirty],
  ['agent', run => run.environment.agent.runtime], ['agent_version', run => run.environment.agent.version],
  ['model', run => run.environment.agent.model], ['effort', run => run.environment.agent.effort],
  ['outcome', run => run.outcome.reason], ['completed', run => run.outcome.completed], ['final_phase', run => run.outcome.final_phase],
  ['turns', run => run.tokens.turns.count], ['wall_min', run => run.wall_ms / 60000],
  ['tokens_source', run => runTokens(run).source], ['tokens_total', run => runTokens(run).total],
  ['tokens_input', run => runTokens(run).usage.input_total], ['tokens_input_cached', run => runTokens(run).usage.input_cached],
  ['tokens_output', run => runTokens(run).usage.output], ['tokens_reasoning', run => runTokens(run).usage.reasoning],
  ['agent_sessions', run => (run.tokens.codex_sessions ?? run.tokens.claude_sessions)?.sessions.length ?? null], ['cost_usd', run => run.tokens.turns.cost_usd],
  ['replans', run => run.process.replans], ['plan_approvals', run => run.process.plan_approvals],
  ['attempts', run => run.process.attempts_started], ['attempts_failed', run => run.process.attempts_failed],
  ['check_runs', run => run.process.check_runs],
  ['check_failures', run => Object.values(run.process.check_failures).reduce((sum, value) => sum + value, 0)],
  ['launch_failures', run => (run.process.check_failures.launch ?? 0) + (run.process.check_failures['launch-permission'] ?? 0)],
  ['repair_blocks', run => run.process.repair_blocks], ['advance_blocked', run => run.process.advance_blocked],
  ['env_checks_failed', run => run.process.environment_checks_failed ?? null], ['environment_blocks', run => run.process.environment_blocks ?? null],
  ['validation_approvals', run => run.process.validation_approvals],
  ['quick_checks', run => run.process.quick_checks ?? null], ['quick_check_failures', run => run.process.quick_check_failures ?? null],
  ['smoke_runs', run => run.process.smoke_runs ?? null],
  ['gems_content_arr', run => run.process.gems_content_arr ?? null], ['gems_symbol_coverage', run => run.process.gems_symbol_coverage ?? null],
  ['developer_continue', run => run.tokens.turns.by_rule.continue ?? 0],
  ['developer_decisions', run => run.tokens.turns.count - (run.tokens.turns.by_rule.continue ?? 0)],
  ['source_media', run => run.content.source_media], ['arr_bytes', run => run.content.arr_bytes], ['arr_bound', run => run.content.arr_bound ?? null],
  ['new_media', run => run.content.new_media],
  ['source_files_changed', run => run.source_integrity.changed.length + run.source_integrity.removed.length + run.source_integrity.added.length],
  ['dest_files_changed', run => run.destination.files_changed], ['dest_insertions', run => run.destination.insertions],
  ['oracle_agreement', run => run.oracle?.agreement ?? null], ['oracle_field_agreement', run => run.oracle?.field_agreement ?? null],
  ['campaign_order', run => run.campaign?.order ?? null]
];

const csvValue = value => {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'number' && !Number.isInteger(value) ? value.toFixed(4) : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function toCsv(runs) {
  return [columns.map(([name]) => name).join(','), ...runs.map(run => columns.map(([, get]) => csvValue(get(run))).join(','))].join('\n') + '\n';
}

export function quantile(values, q) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
}

/** Wilson score interval for a proportion (95 % by default). */
export function wilson(successes, n, z = 1.96) {
  if (!n) return null;
  const p = successes / n;
  const denominator = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denominator;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denominator;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

const format = value => (value === null ? '—' : Math.abs(value) >= 100 ? Math.round(value).toLocaleString('en-US') : value.toFixed(2));
const spread = values => {
  const median = quantile(values, 0.5);
  return median === null ? '—' : `${format(median)} [${format(quantile(values, 0.25))}–${format(quantile(values, 0.75))}]`;
};

export function summaryMarkdown(runs) {
  const groups = new Map();
  for (const run of runs) {
    const key = `${run.experiment.label}|${run.experiment.game ?? ''}|${run.route.source} → ${run.route.target}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  const lines = [
    '# Harness summary', '',
    'Median [Q1–Q3] per configuration, game and route. Success is reaching `complete`; the interval is Wilson 95 %.', '',
    '| Configuration | Game | Route | n | Success | Tokens | Wall min | Turns | Replans | Failed attempts | ARR (bytes) | ARR (used) | New media | Oracle |',
    '| --- | --- | --- | ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const [key, items] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const [label, game, route] = key.split('|');
    const successes = items.filter(run => run.outcome.completed).length;
    const interval = wilson(successes, items.length);
    const get = name => items.map(run => columns.find(([column]) => column === name)[1](run));
    lines.push(`| ${label} | ${game || '—'} | ${route} | ${items.length} | ${successes}/${items.length} (${interval.map(value => value.toFixed(2)).join('–')}) | ` +
      `${spread(get('tokens_total'))} | ${spread(get('wall_min'))} | ${spread(get('turns'))} | ${spread(get('replans'))} | ` +
      `${spread(get('attempts_failed'))} | ${spread(get('arr_bytes'))} | ${spread(get('arr_bound'))} | ${spread(get('new_media'))} | ` +
      `${spread(get('oracle_agreement'))} |`);
  }
  const reasons = {};
  for (const run of runs) reasons[run.outcome.reason] = (reasons[run.outcome.reason] ?? 0) + 1;
  lines.push('', '## Stop reasons', '', ...Object.entries(reasons).map(([reason, count]) => `- \`${reason}\`: ${count}`), '');
  return lines.join('\n');
}

export async function writeReport(root, outputDirectory = root) {
  const runs = await findRuns(root);
  await writeFile(join(outputDirectory, 'runs.csv'), toCsv(runs));
  await writeFile(join(outputDirectory, 'summary.md'), summaryMarkdown(runs));
  return { runs: runs.length, csv: join(outputDirectory, 'runs.csv'), summary: join(outputDirectory, 'summary.md') };
}
