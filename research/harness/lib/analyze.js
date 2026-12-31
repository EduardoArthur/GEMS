import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readHistory } from './metrics.js';
import { columns, findRuns, quantile } from './report.js';
import { bootstrapMedianDifference, cliffsDelta, cohensKappa, fisherExact, holm, mannWhitney, median, wilcoxonSignedRank } from './stats.js';

/** Metrics compared between configurations and the direction that counts as an improvement. */
const comparedMetrics = [
  ['tokens_total', 'lower'], ['wall_min', 'lower'], ['turns', 'lower'], ['developer_decisions', 'lower'],
  ['replans', 'lower'], ['attempts_failed', 'lower'], ['arr_bound', 'higher'], ['new_media', 'lower'], ['gems_symbol_coverage', 'higher'],
  ['oracle_agreement', 'higher']
];

const value = (run, name) => columns.find(([column]) => column === name)[1](run);
const cell = run => `${run.experiment.game ?? 'game'} · ${run.route.source} → ${run.route.target}`;
const quartiles = values => [0.25, 0.5, 0.75].map(q => quantile(values, q));
const format = number => (number === null || number === undefined ? '—' : Math.abs(number) >= 100 ? Math.round(number).toLocaleString('en-US') : Number(number.toFixed(3)).toString());

/**
 * Compare a treatment configuration with a baseline over the cells (game and route) both measured, metric by
 * metric: a game only one of them ran would otherwise shift the pooled values. Pooled runs: Mann-Whitney U, Cliff's delta and a bootstrap interval for the median difference.
 * Across cells: Wilcoxon signed-rank on the cell medians. Success: Fisher's exact test. p-values are
 * Holm-adjusted across the compared metrics.
 */
export async function analyze(root, { baseline, treatment }) {
  const runs = await findRuns(root);
  const labelled = [baseline, treatment].map(label => runs.filter(run => run.experiment.label === label));
  const [allA, allB] = labelled;
  if (!allA.length || !allB.length) throw new Error(`Need runs for both labels; found ${allA.length} for ${baseline} and ${allB.length} for ${treatment}.`);
  const cells = [...new Set(allA.map(cell))].filter(key => allB.some(run => cell(run) === key)).sort();
  if (!cells.length) throw new Error(`${baseline} and ${treatment} have no game and route in common.`);
  const [a, b] = labelled.map(group => group.filter(run => cells.includes(cell(run))));
  const metrics = comparedMetrics.map(([name, better]) => {
    const measured = (group, key) => group.filter(run => cell(run) === key).map(run => value(run, name)).filter(Number.isFinite);
    const paired = cells.map(key => [measured(a, key), measured(b, key)]).filter(([p, q]) => p.length && q.length);
    if (!paired.length) return { name, better, available: false };
    const x = paired.flatMap(([p]) => p);
    const y = paired.flatMap(([, q]) => q);
    return {
      name, better, available: true, n: [x.length, y.length],
      baseline: quartiles(x), treatment: quartiles(y),
      difference: bootstrapMedianDifference(x, y),
      cliff: cliffsDelta(y, x),
      pooled: mannWhitney(x, y),
      cells: wilcoxonSignedRank(paired.map(([p, q]) => median(q) - median(p)))
    };
  });
  const adjusted = holm(metrics.map(metric => (metric.available ? metric.pooled.p : NaN)));
  metrics.forEach((metric, index) => {
    if (metric.available) metric.pooled.p_holm = adjusted[index];
  });
  const success = [a, b].map(group => [group.filter(run => run.outcome.completed).length, group.length]);
  return {
    baseline, treatment, cells, left_out: allA.length + allB.length - a.length - b.length,
    success: { baseline: success[0], treatment: success[1], p: fisherExact([[success[0][0], success[0][1] - success[0][0]], [success[1][0], success[1][1] - success[1][0]]]) },
    metrics
  };
}

export function analysisMarkdown(result) {
  const lines = [
    `# ${result.treatment} versus ${result.baseline}`, '',
    `Cells compared (game · route): ${result.cells.join('; ')}.${result.left_out ? ` ${result.left_out} run(s) left out: only one configuration ran their cell.` : ''}`, '',
    `Success: ${result.success.baseline[0]}/${result.success.baseline[1]} versus ${result.success.treatment[0]}/${result.success.treatment[1]} (Fisher exact p = ${format(result.success.p)}).`, '',
    '| Metric | Better | n | Baseline median [Q1–Q3] | Treatment median [Q1–Q3] | Δ median (95 % bootstrap) | Cliff δ | p (Mann-Whitney) | p Holm | p cells (Wilcoxon) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const metric of result.metrics) {
    if (!metric.available) {
      lines.push(`| ${metric.name} | ${metric.better} | — | — | — | — | — | — | — | — |`);
      continue;
    }
    const spread = q => `${format(q[1])} [${format(q[0])}–${format(q[2])}]`;
    lines.push(`| ${metric.name} | ${metric.better} | ${metric.n.join('/')} | ${spread(metric.baseline)} | ${spread(metric.treatment)} | ` +
      `${format(metric.difference.difference)} (${format(metric.difference.low)} to ${format(metric.difference.high)}) | ` +
      `${format(metric.cliff.delta)} ${metric.cliff.magnitude} | ${format(metric.pooled.p)} (${metric.pooled.method}) | ${format(metric.pooled.p_holm)} | ` +
      `${format(metric.cells.p)} (n=${metric.cells.n}) |`);
  }
  lines.push('', 'Cliff δ is P(treatment > baseline) − P(treatment < baseline). Deterministic runs (the scripted agent) give no variance: read their differences as exact, not as tests.', '');
  return lines.join('\n');
}

/** One specification per configuration, so the ablation runs each phase's commit with the same game and route. */
export async function writeMatrix(templateFile, configsFile, outputDirectory) {
  const template = JSON.parse(await readFile(templateFile, 'utf8'));
  const configs = JSON.parse(await readFile(configsFile, 'utf8'));
  // Relative paths in the template are re-anchored to the output folder.
  const anchor = value => (typeof value === 'string' && !isAbsolute(value) ? relative(outputDirectory, resolve(dirname(templateFile), value)).split(sep).join('/') || '.' : value);
  template.source = { ...template.source, path: anchor(template.source?.path) };
  if (template.target?.template) template.target = { ...template.target, template: anchor(template.target.template) };
  // Every configuration of the matrix writes to the same runs folder, next to its specifications.
  template.outputDir = 'runs';
  const written = [];
  for (const config of configs) {
    // A scripted scenario is a condition of the experiment: it joins the game in the cell key.
    const game = template.agent?.runtime === 'scripted' ? `${template.game}/${template.scripted?.scenario ?? 'happy'}` : template.game;
    const spec = {
      ...template, id: `${template.id}-${config.label}`, label: config.label, game,
      description: config.description ?? template.description, gems: { ref: config.ref }
    };
    const file = join(outputDirectory, `${spec.id}.json`);
    await writeFile(file, `${JSON.stringify(spec, null, 2)}\n`);
    written.push(file);
  }
  return written;
}

const csvCell = value => {
  const text = value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim();
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field || row.length) rows.push([...row, field]);
  const [header, ...body] = rows.filter(item => item.some(cellValue => cellValue !== ''));
  return body.map(item => Object.fromEntries(header.map((name, index) => [name, item[index] ?? ''])));
}

function failureRows(run, history, turns) {
  const turnAt = timestamp => {
    const at = Date.parse(timestamp);
    return turns.filter(turn => Date.parse(turn.started_at) <= at).at(-1);
  };
  const rows = [];
  const add = (entry, kind, fields) => {
    const turn = turnAt(entry.timestamp);
    rows.push({
      event_key: `${run.run_id}#${entry.sequence}`, label: run.experiment.label, game: run.experiment.game, route: `${run.route.source} → ${run.route.target}`,
      phase: entry.phase, kind, turn: turn?.turn ?? '', agent_excerpt: (turn?.text ?? '').slice(0, 240), ...fields
    });
  };
  for (const entry of history) {
    if (entry.type === 'technical-check-finished' && entry.check?.outcome !== 'passed') {
      add(entry, 'check-failure', { check: entry.check?.check_id, failure_class: entry.check?.failure_class ?? entry.check?.failure_kind ?? '', signature: entry.check?.signature ?? '', summary: entry.check?.summary?.[0] ?? entry.check?.error ?? '' });
    } else if (entry.type === 'quick-check' && entry.passed === false) {
      add(entry, 'quick-check-failure', { summary: (entry.rules ?? []).join(' ') });
    } else if (entry.type === 'environment-checked' && entry.check?.passed === false) {
      add(entry, 'environment-check-failure', { failure_class: 'environment', summary: entry.check.results?.find(item => item.outcome !== 'passed')?.summary?.[0] ?? entry.check.failures?.join(' ') });
    } else if (entry.type === 'attempt-finished' && (entry.environment_block || entry.repair_block || entry.replan_request)) {
      const kind = entry.environment_block ? 'environment-block' : entry.repair_block ? 'repair-block' : 'replan-request';
      add(entry, kind, { summary: entry.environment_block?.reason ?? entry.repair_block?.reason ?? entry.replan_request?.reason });
    } else if (entry.type === 'replanned') {
      add(entry, 'replan', { summary: entry.reason });
    } else if (entry.type === 'advance-blocked') {
      add(entry, 'advance-blocked', { summary: entry.blockers?.[0] });
    } else if (entry.type === 'content-checked' && entry.trigger === 'finish') {
      add(entry, 'content-block', { summary: `new media ${entry.new_media}, unbound ${entry.unbound}` });
    }
  }
  return rows;
}

const failureColumns = ['event_key', 'label', 'game', 'route', 'phase', 'kind', 'check', 'failure_class', 'signature', 'turn', 'summary', 'agent_excerpt', 'mast_category', 'mast_mode', 'domain_class', 'notes'];

/** Every failure, block and replan of every run, as rows for qualitative coding (R0.5). */
export async function extractFailures(root, { blind = false } = {}) {
  let rows = [];
  for (const run of await findRuns(root)) {
    const history = run.workspace?.target ? await readHistory(run.workspace.target).catch(() => []) : [];
    const turns = await readFile(join(run.workspace?.run_dir ?? '', 'turns.jsonl'), 'utf8')
      .then(text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)), () => []);
    rows.push(...failureRows(run, history, turns));
  }
  let selected = failureColumns;
  if (blind) {
    // Coders see neither the configuration nor the route, and rows are in an order unrelated to either.
    const hidden = new Set(['label', 'game', 'route']);
    selected = failureColumns.filter(column => !hidden.has(column));
    const order = row => createHash('sha256').update(row.event_key).digest('hex');
    rows = rows.map(row => ({ ...row, event_key: order(row).slice(0, 16), source_key: row.event_key }))
      .sort((a, b) => a.event_key.localeCompare(b.event_key));
  }
  const toCsv = names => [names.join(','), ...rows.map(row => names.map(name => csvCell(row[name])).join(','))].join('\n') + '\n';
  return { csv: toCsv(selected), key: blind ? toCsv(['event_key', 'source_key']) : null };
}

/** Agreement between two coders on one column, matching rows by event_key. */
export function agreement(firstCsv, secondCsv, column) {
  const first = new Map(parseCsv(firstCsv).map(row => [row.event_key, row[column]]));
  const second = new Map(parseCsv(secondCsv).map(row => [row.event_key, row[column]]));
  const keys = [...first.keys()].filter(key => second.has(key) && first.get(key) && second.get(key));
  const result = cohensKappa(keys.map(key => first.get(key)), keys.map(key => second.get(key)));
  return result && { column, ...result, disagreements: keys.filter(key => first.get(key) !== second.get(key)).slice(0, 20) };
}
