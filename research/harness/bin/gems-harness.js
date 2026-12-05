#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Command } from 'commander';
import { agreement, analysisMarkdown, analyze, extractFailures, writeMatrix } from '../lib/analyze.js';
import { runSchedule, writeSchedule } from '../lib/campaign.js';
import { runOracle } from '../lib/oracle.js';
import { writeReport } from '../lib/report.js';
import { runExperiment } from '../lib/run.js';
import { loadSpec } from '../lib/spec.js';

const [major] = process.versions.node.split('.').map(Number);
if (major < 20) {
  console.error(`The harness and GEMS need Node.js 20 or newer; this is ${process.version}.`);
  process.exit(1);
}

const program = new Command();
program.name('gems-harness').description('Run reproducible GEMS migrations and collect research metrics');

program.command('run <spec>')
  .description('Run every repetition of an experiment specification')
  .option('-n, --repetitions <count>', 'Override the number of repetitions', value => Number.parseInt(value, 10))
  .option('--prepare-only', 'Prepare the workspace and install GEMS without starting the agent')
  .action(async (file, options) => {
    const spec = await loadSpec(file);
    const records = await runExperiment(spec, { repetitions: options.repetitions ?? spec.repetitions, prepareOnly: options.prepareOnly });
    const failed = records.filter(record => record.outcome && !record.outcome.completed).length;
    console.log(`${records.length} run(s) in ${resolve(spec.outputDir, spec.id)}; ${failed} did not complete.`);
  });

program.command('matrix <template> <configs>')
  .description('Write one specification per configuration (label and GEMS ref) from a template, for the ablation')
  .option('-o, --out <dir>', 'Folder for the specifications (default: the template folder)')
  .action(async (template, configs, options) => {
    const files = await writeMatrix(resolve(template), resolve(configs), resolve(options.out ?? dirname(resolve(template))));
    console.log(files.join('\n'));
  });

const integer = value => Number.parseInt(value, 10);

program.command('schedule <specs...>')
  .description('Write a randomized run order (seeded) over the repetitions of a set of specifications')
  .requiredOption('--seed <n>', 'Integer seed, recorded with the protocol', integer)
  .option('-n, --repetitions <count>', 'Repetitions per specification (default: the one in each specification)', integer)
  .option('-o, --out <file>', 'Schedule file (default: schedule-<seed>.json in the current folder)')
  .action(async (specs, options) => {
    const { file, schedule } = await writeSchedule(specs.map(spec => resolve(spec)), {
      seed: options.seed, repetitions: options.repetitions, out: options.out ?? `schedule-${options.seed}.json`
    });
    console.log(`${schedule.entries.length} run(s) in random order → ${file}`);
  });

program.command('campaign <schedule>')
  .description('Run a schedule in order, one run at a time; running it again resumes after the last finished run')
  .option('--output-dir <dir>', 'Write runs here instead of the outputDir of each specification (for example, the pilot)')
  .action(async (schedule, options) => {
    const summary = await runSchedule(resolve(schedule), { outputDir: options.outputDir });
    console.log(`${summary.ran} run(s) now, ${summary.skipped} already finished, ${summary.repeated} repeated after an interruption; ${summary.completed} completed. Log: ${summary.log}`);
  });

program.command('oracle <sourceTrace> <targetTrace>')
  .description('Compare a target state trace with the source trace; --attach writes oracle.json for report and analyze')
  .option('--config <file>', 'Ignore, tolerance and alias rules (JSON)')
  .option('--attach <runDir>', 'Run folder that receives oracle.json')
  .action(async (sourceTrace, targetTrace, options) => {
    const target = resolve(targetTrace);
    const result = await runOracle({ sourceTrace: resolve(sourceTrace), targetTrace: target, config: options.config ? resolve(options.config) : {} }, { targetDir: dirname(target) });
    if (options.attach) await writeFile(join(resolve(options.attach), 'oracle.json'), `${JSON.stringify(result, null, 2)}\n`);
    // The first divergence stays in the summary; the full list is in oracle.json.
    console.log(JSON.stringify({ ...result, divergences: undefined }, null, 2));
  });

program.command('analyze <runs>')
  .description('Compare a treatment configuration with a baseline: medians, bootstrap interval, Cliff delta, exact tests, Holm')
  .requiredOption('--baseline <label>', 'Baseline configuration label')
  .requiredOption('--treatment <label>', 'Treatment configuration label')
  .action(async (runs, { baseline, treatment }) => {
    const result = await analyze(resolve(runs), { baseline, treatment });
    const name = `analysis-${baseline}-vs-${treatment}`.replace(/[^A-Za-z0-9._-]+/g, '_');
    await writeFile(join(resolve(runs), `${name}.json`), `${JSON.stringify(result, null, 2)}\n`);
    await writeFile(join(resolve(runs), `${name}.md`), analysisMarkdown(result));
    console.log(`${join(resolve(runs), name)}.md and .json`);
  });

program.command('failures <runs>')
  .description('Extract every failure, block and replan into failures.csv for coding (MAST and domain classes)')
  .option('-o, --out <file>', 'Output CSV (default: <runs>/failures.csv)')
  .option('--blind', 'Hide configuration, game and route and shuffle rows; write the key to <out>.key.csv')
  .action(async (runs, options) => {
    const file = resolve(options.out ?? join(runs, options.blind ? 'failures-blind.csv' : 'failures.csv'));
    const { csv, key } = await extractFailures(resolve(runs), { blind: options.blind });
    await writeFile(file, csv);
    if (key) await writeFile(`${file.replace(/\.csv$/, '')}.key.csv`, key);
    console.log(key ? `${file} (key: ${file.replace(/\.csv$/, '')}.key.csv)` : file);
  });

program.command('kappa <first> <second>')
  .description('Cohen\'s kappa between two coders of failures.csv on one column')
  .requiredOption('--column <name>', 'Coded column, for example mast_mode or domain_class')
  .action(async (first, second, { column }) => {
    console.log(JSON.stringify(agreement(await readFile(first, 'utf8'), await readFile(second, 'utf8'), column), null, 2));
  });

program.command('report <runs>')
  .description('Aggregate run.json files under a folder into runs.csv and summary.md')
  .option('-o, --out <dir>', 'Output folder (default: the runs folder)')
  .action(async (runs, options) => {
    const result = await writeReport(resolve(runs), options.out ? resolve(options.out) : resolve(runs));
    console.log(`${result.runs} run(s) → ${result.csv} and ${result.summary}`);
  });

program.parseAsync().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
