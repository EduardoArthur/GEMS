#!/usr/bin/env node
import { resolve } from 'node:path';
import { Command } from 'commander';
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
