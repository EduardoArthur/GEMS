import { createHash } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { runOnce } from './run.js';
import { loadSpec } from './spec.js';
import { random } from './stats.js';

/** Seeded Fisher-Yates shuffle: the same seed and items always give the same order. */
export function shuffle(items, seed) {
  const next = random(seed);
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(next() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

/**
 * Write a randomized run order for a set of specifications (protocol §3 and §5.4). Each specification
 * contributes its repetitions; the order depends only on the seed and the set of specifications, not on
 * the order they were given in. Spec digests are recorded so a later change is detected before running.
 */
export async function writeSchedule(specFiles, { seed, repetitions, out }) {
  if (!Number.isInteger(seed)) throw new Error('A schedule needs an integer seed, recorded with the protocol.');
  if (repetitions !== undefined && !(Number.isInteger(repetitions) && repetitions > 0)) throw new Error('repetitions must be a positive integer');
  const file = resolve(out);
  const entries = [];
  const ids = new Set();
  for (const specFile of specFiles) {
    const spec = await loadSpec(specFile);
    if (ids.has(spec.id)) throw new Error(`Two specifications share the id ${spec.id}; their runs would share a folder.`);
    ids.add(spec.id);
    for (let repetition = 1; repetition <= (repetitions ?? spec.repetitions); repetition++) {
      entries.push({
        spec: relative(dirname(file), spec.file).split(sep).join('/'), spec_digest: spec.digest,
        experiment: spec.id, label: spec.label, game: spec.game, repetition
      });
    }
  }
  entries.sort((a, b) => a.experiment.localeCompare(b.experiment) || a.repetition - b.repetition);
  const schedule = {
    schema_version: 1, seed, created_at: new Date().toISOString(),
    entries: shuffle(entries, seed).map((entry, index) => ({ order: index + 1, ...entry }))
  };
  await writeFile(file, `${JSON.stringify(schedule, null, 2)}\n`);
  return { file, schedule };
}

export const campaignLog = scheduleFile => `${resolve(scheduleFile).replace(/\.json$/i, '')}.log.jsonl`;

async function readLog(file) {
  const text = await readFile(file, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

/**
 * Run a schedule in order, one run at a time. The log next to the schedule records every start and
 * finish: running the same schedule again skips finished entries and repeats an interrupted one,
 * marking it as a repetition (protocol §5.4 asks for interrupted runs to be repeated and recorded).
 */
export async function runSchedule(scheduleFile, { outputDir = null, log = console.log, run = runOnce } = {}) {
  const file = resolve(scheduleFile);
  const raw = await readFile(file, 'utf8');
  const schedule = JSON.parse(raw);
  if (schedule.schema_version !== 1 || !Array.isArray(schedule.entries)) throw new Error(`${scheduleFile} is not a harness schedule.`);
  const id = createHash('sha256').update(raw).digest('hex').slice(0, 16);
  const logFile = campaignLog(file);
  const events = await readLog(logFile);
  const output = outputDir ? resolve(outputDir) : null;
  const previous = events.find(event => event.event === 'started');
  if (previous && previous.output_dir !== output) {
    throw new Error(`This schedule ran with output folder ${previous.output_dir ?? '(each specification\'s outputDir)'}; pass the same --output-dir or write a new schedule.`);
  }
  const finished = new Set(events.filter(event => event.event === 'finished').map(event => event.order));
  const write = event => appendFile(logFile, `${JSON.stringify({ at: new Date().toISOString(), schedule: id, ...event })}\n`);
  const summary = { schedule: file, log: logFile, total: schedule.entries.length, skipped: 0, ran: 0, repeated: 0, completed: 0 };

  for (const entry of schedule.entries) {
    if (finished.has(entry.order)) {
      summary.skipped++;
      continue;
    }
    const spec = await loadSpec(resolve(dirname(file), entry.spec));
    if (spec.digest !== entry.spec_digest) {
      throw new Error(`${entry.spec} changed after the schedule was written. Record the change as a deviation and write a new schedule.`);
    }
    if (output) spec.outputDir = output;
    const interrupted = events.filter(event => event.order === entry.order && event.event === 'started').length;
    if (interrupted) summary.repeated++;
    log(`[${entry.order}/${schedule.entries.length}] ${entry.experiment} r${entry.repetition}${interrupted ? ` (repeat after ${interrupted} interrupted)` : ''}`);
    await write({ event: 'started', order: entry.order, experiment: entry.experiment, repetition: entry.repetition, output_dir: output, repeat: interrupted });
    let record;
    try {
      record = await run(spec, entry.repetition, { log, campaign: { schedule: basename(file), schedule_id: id, seed: schedule.seed, order: entry.order } });
    } catch (error) {
      await write({ event: 'failed', order: entry.order, error: error.message });
      throw error;
    }
    await write({ event: 'finished', order: entry.order, run_id: record.run_id, outcome: record.outcome?.reason ?? null });
    summary.ran++;
    if (record.outcome?.completed) summary.completed++;
  }
  return summary;
}
