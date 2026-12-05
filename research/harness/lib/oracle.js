import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { childEnvironment, runProcess } from './process.js';

/**
 * State oracle (protocol §4 and §6). Source and target games, driven by the same input script, write one
 * JSON object per step: an integer `step` plus the observed state (room, score, positions...). Nested
 * objects and arrays are compared field by field through their dot paths, for example `snake.0.x`.
 */
export function flatten(value, prefix = '', into = {}) {
  if (value !== null && typeof value === 'object' && Object.keys(value).length) {
    for (const [key, item] of Object.entries(value)) flatten(item, prefix ? `${prefix}.${key}` : key, into);
  } else {
    into[prefix] = value;
  }
  return into;
}

/** Parse a trace. A source trace must be clean; a target trace may end in a line cut by a crash. */
export function parseTrace(text, { name = 'trace', lenient = false } = {}) {
  const steps = new Map();
  let invalid = 0;
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      record = null;
    }
    if (!record || typeof record !== 'object' || !Number.isInteger(record.step) || steps.has(record.step)) {
      if (!lenient) throw new Error(`${name} line ${index + 1}: expected a JSON object with a unique integer "step".`);
      invalid++;
      return;
    }
    const { step, ...state } = record;
    steps.set(step, Object.keys(state).length ? flatten(state) : {});
  });
  return { steps, invalid };
}

/** `*` matches one path segment and `**` any number of them. */
const pattern = glob => new RegExp(`^${glob.split('.').map(part => (part === '**' ? '.+' : part === '*' ? '[^.]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('\\.')}$`);

/**
 * Comparison rules: `ignore` (paths left out, such as timers), `tolerance` (absolute, for numbers; one
 * number for every path or patterns mapped to numbers) and `aliases` (source value → target value per
 * path, for names that differ between engines, such as rooms and scenes).
 */
export function oracleRules(config = {}) {
  const ignore = (config.ignore ?? []).map(pattern);
  const tolerance = typeof config.tolerance === 'number'
    ? [[/^/, config.tolerance]]
    : Object.entries(config.tolerance ?? {}).map(([glob, amount]) => [pattern(glob), amount]);
  const aliases = Object.entries(config.aliases ?? {}).map(([glob, map]) => [pattern(glob), map]);
  return {
    ignored: path => ignore.some(regex => regex.test(path)),
    tolerance: path => tolerance.find(([regex]) => regex.test(path))?.[1] ?? 0,
    alias: (path, value) => {
      const map = aliases.find(([regex]) => regex.test(path))?.[1];
      return map && typeof value === 'string' && Object.hasOwn(map, value) ? map[value] : value;
    }
  };
}

const same = (expected, actual, tolerance) => (typeof expected === 'number' && typeof actual === 'number'
  ? Math.abs(expected - actual) <= tolerance
  : JSON.stringify(expected) === JSON.stringify(actual));

/**
 * Agreement of the target trace with the source trace. The source defines the steps and fields: a step
 * agrees when every compared field agrees; a missing step or field disagrees; extra target fields and
 * steps are reported but not counted.
 */
export function compareTraces(sourceText, targetText, config = {}) {
  const source = parseTrace(sourceText, { name: 'source trace' });
  if (!source.steps.size) throw new Error('The source trace has no steps.');
  const target = parseTrace(targetText, { name: 'target trace', lenient: true });
  const rules = oracleRules(config);
  const divergences = [];
  const diverge = item => {
    if (divergences.length < 20) divergences.push(item);
  };
  let matchedSteps = 0;
  let fields = 0;
  let matchedFields = 0;
  let missingSteps = 0;
  for (const [step, expected] of [...source.steps].sort(([a], [b]) => a - b)) {
    const compared = Object.keys(expected).filter(path => !rules.ignored(path));
    fields += compared.length;
    const actual = target.steps.get(step);
    if (!actual) {
      missingSteps++;
      diverge({ step, path: null, source: null, target: '(missing step)' });
      continue;
    }
    let agrees = true;
    for (const path of compared) {
      const want = rules.alias(path, expected[path]);
      if (Object.hasOwn(actual, path) && same(want, actual[path], rules.tolerance(path))) {
        matchedFields++;
      } else {
        agrees = false;
        diverge({ step, path, source: expected[path], target: Object.hasOwn(actual, path) ? actual[path] : '(missing field)' });
      }
    }
    if (agrees) matchedSteps++;
  }
  return {
    steps: source.steps.size, matched_steps: matchedSteps, agreement: matchedSteps / source.steps.size,
    fields, matched_fields: matchedFields, field_agreement: fields ? matchedFields / fields : null,
    missing_steps: missingSteps, extra_steps: [...target.steps.keys()].filter(step => !source.steps.has(step)).length,
    invalid_target_lines: target.invalid, first_divergence: divergences[0] ?? null, divergences
  };
}

const digest = text => createHash('sha256').update(text).digest('hex');

async function loadConfig(config) {
  if (typeof config !== 'string') return config ?? {};
  return JSON.parse(await readFile(config, 'utf8'));
}

/**
 * Produce the target trace (optional command, run in the target folder) and compare it with the source
 * trace. `{target}` and `{trace}` in the command become the target folder and the trace path. A missing
 * target trace means the migrated game did not run the script: agreement 0, with the reason.
 */
export async function runOracle({ sourceTrace, targetTrace, command = null, config = {}, timeoutMinutes = 10 }, { targetDir }) {
  const sourceText = await readFile(sourceTrace, 'utf8');
  const tracePath = resolve(targetDir, targetTrace);
  const result = { source_trace: sourceTrace, source_digest: digest(sourceText), target_trace: tracePath, command: null };
  if (command?.length) {
    const argv = command.map(part => part.replaceAll('{target}', targetDir).replaceAll('{trace}', tracePath));
    const run = await runProcess(argv[0], argv.slice(1), { cwd: targetDir, env: childEnvironment(), timeoutMs: timeoutMinutes * 60000 });
    result.command = {
      argv, exit_code: run.exitCode, timed_out: run.timedOut,
      output: (run.stderr || run.stdout || run.error || '').trim().slice(-2000)
    };
  }
  const targetText = await readFile(tracePath, 'utf8').catch(() => null);
  if (targetText === null) {
    const steps = parseTrace(sourceText, { name: 'source trace' }).steps.size;
    return { ...result, target_digest: null, steps, matched_steps: 0, agreement: 0, field_agreement: 0, error: 'The target trace was not written.' };
  }
  return { ...result, target_digest: digest(targetText), ...compareTraces(sourceText, targetText, await loadConfig(config)) };
}
