import { readFile } from 'node:fs/promises';
import { Option } from 'commander';
import { Migration } from '../../gems/migration.js';
import { nextPhase } from '../../gems/migration-contracts.js';
import { usageReaders } from '../../gems/assistants.js';
import { importUsage, usageSources } from '../../gems/token-usage.js';
import { autoTrackUsage, checkpointUsage, migrationUsageReport, trackUsage } from '../../gems/automatic-usage.js';
import { bundleEvidence } from '../../gems/evidence-runs.js';
import { renderPlanReview } from '../../gems/plan-review.js';

const print = value => console.log(JSON.stringify(value, null, 2));

function printContract(report) {
  print(report);
  if (!report.passed) process.exitCode = 1;
}

function printHandoff(report, format) {
  if (format === 'json') return printContract(report);

  const transition = report.next ? `${report.phase} → ${report.next}` : report.phase;
  const status = report.passed ? (report.next ? 'Ready' : 'Delivery records intact') : 'Blocked';
  const lines = [
    `# Migration handoff — ${transition}`, '',
    `**${status}** · History event ${report.sequence}`, '',
    `Contract checks include ${report.checks.charAt(0).toLowerCase()}${report.checks.slice(1)}`
  ];
  if (report.recipient) lines.push('', `**Recipient** · ${report.recipient}`);
  if (report.artifacts.length) {
    lines.push('', '## Records for the receiving phase', '', ...report.artifacts.map(path => `- \`${path}\``));
  }
  if (report.blockers.length) {
    lines.push('', '## Blockers', '', ...report.blockers.map(message => `    ${message}`));
  }
  console.log(lines.join('\n'));
  if (!report.passed) process.exitCode = 1;
}

export function registerMigrationCommands(program) {
  program.command('status')
    .description('Show the current migration phase, approval, attempts, and blockers')
    .option('--full', 'Include the complete recorded state with file fingerprints and evidence')
    .addOption(new Option('--summary', 'Compact status (the default)').hideHelp())
    .action(async ({ full }) => print(await (await Migration.load()).status(!full)));

  const env = program.command('env').description('Record and verify how this machine builds and tests the destination');
  env.command('check')
    .description('Locate every executable, check tool versions and run preflight commands from migration-environment.json')
    .option('--actor <name>', 'Person or agent recording the check', 'gems-orchestrator')
    .action(async ({ actor }) => {
      const result = await (await Migration.load()).checkEnvironment(actor);
      print(result);
      if (!result.passed) process.exitCode = 1;
    });
  const check = program.command('check').description('Run cheap checks while implementing');
  check
    .command('content')
    .description('Report new media and whether every preserved original is used, and write content-report.json')
    .option('--actor <name>', 'Person or agent running the check', 'gems-orchestrator')
    .action(async ({ actor }) => {
      const result = await (await Migration.load()).contentCheck(actor);
      print(result);
      if (!result.passed) process.exitCode = 1;
    });

  check.command('coverage')
    .description('Report which source functions and events have a src: annotation in the destination, and write coverage-report.json')
    .option('--actor <name>', 'Person or agent running the check', 'gems-orchestrator')
    .action(async ({ actor }) => print(await (await Migration.load()).coverageCheck(actor)));

  check.command('quick [files...]')
    .description('Static project checks and quick commands for the open attempt\'s paths or the given files')
    .option('--actor <name>', 'Person or agent running the check', 'gems-engine-specialist')
    .action(async (files, { actor }) => {
      const result = await (await Migration.load()).quickCheck(actor, files ?? []);
      print(result);
      if (!result.passed) process.exitCode = 1;
    });

  program.command('source').description('Inspect the source project')
    .command('scan')
    .description('Inventory the source files, authored content and references into source-inventory.json')
    .option('--actor <name>', 'Person or agent running the scan', 'gems-source-analyst')
    .action(async ({ actor }) => print(await (await Migration.load()).scanSource(actor)));

  program.command('project').description('Maintain destination project records')
    .command('register')
    .description('Register new resources in the project records, for destination engines that keep a project registry')
    .option('--actor <name>', 'Person or agent registering the records', 'gems-engine-specialist')
    .action(async ({ actor }) => print(await (await Migration.load()).registerProject(actor)));

  program.command('assets').description('Move original content into the destination')
    .command('transfer')
    .description('Copy the open attempt\'s mapped originals and run the destination engine\'s transfer step')
    .requiredOption('--actor <name>', 'Implementer assigned to the open attempt')
    .action(async ({ actor }) => print(await (await Migration.load()).transferAssets(actor)));

  env.command('show')
    .description('Show the environment record and the last recorded check')
    .action(async () => {
      const migration = await Migration.load();
      const { data, digest } = await migration.artifacts.read('environment');
      const { state } = await migration.state.current();
      print({ environment: data, digest, last_check: state.environment_check ?? null, current: state.environment_check?.digest === digest });
    });

  program.command('next')
    .description('Show the next action, the role that owns it and the commands to run, from the recorded state')
    .action(async () => print(await (await Migration.load()).next()));

  program.command('history')
    .description('Show recorded migration events in sequence')
    .addOption(new Option('--phase <phase>', 'Filter by the phase where the event occurred').choices(Object.keys(nextPhase).concat('complete')))
    .action(async ({ phase }) => print(await (await Migration.load()).history(phase)));

  const usage = program.command('usage').description('Import and summarize model token usage');
  usage.command('import <file>')
    .description('Import an assistant usage stream from a file or from stdin (-)')
    .addOption(new Option('--source <name>', 'Usage stream type (default: the first one of the configured assistant)').choices(usageSources.map(([source]) => source)))
    .addOption(new Option('--phase <phase>', 'GEMS phase for this run').choices(Object.keys(nextPhase)).makeOptionMandatory())
    .option('--attempt <id>', 'GEMS implementation attempt ID')
    .option('--revision <id>', 'Approved plan revision for this run')
    .option('--model <name>', 'Model used in this run')
    .option('--effort <name>', 'Reasoning effort used in this run')
    .option('--duration <ms>', 'Measured wall-clock duration in milliseconds', value => {
      const duration = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isSafeInteger(duration)) throw new Error('--duration must be a nonnegative integer.');
      return duration;
    })
    .option('--from <time>', 'Inclusive ISO timestamp for a session log')
    .option('--to <time>', 'Exclusive ISO timestamp for a session log')
    .action(async (file, options) => print(await importUsage(await Migration.load(), file, options)));

  usage.command('report')
    .description('Show current token usage by phase and across the migration')
    .addOption(new Option('--phase <phase>', 'Filter by GEMS phase').choices(Object.keys(nextPhase)))
    .action(async ({ phase }) => print(await migrationUsageReport(await Migration.load(), phase)));

  usage.command('track')
    .description('Track the current assistant session, or a selected local session, for this migration')
    .addOption(new Option('--assistant <id>', 'Assistant whose session to track (default: the configured one)').choices(usageReaders.map(({ id }) => id)))
    .option('--thread <id>', 'Session (thread) ID for this destination project')
    .action(async ({ assistant, thread }) => print(await trackUsage((await Migration.load()).artifacts, { assistant, session: thread })));

  const evidence = program.command('evidence').description('Manage reusable verification evidence');
  evidence.command('bundle <id>')
    .description('Index the files from one execution for use by multiple criteria')
    .requiredOption('--scenario <name>', 'Scenario executed')
    .requiredOption('--revision <id>', 'Approved plan revision')
    .requiredOption('--candidate <revision>', 'Candidate that produced the evidence')
    .requiredOption('--file <path...>', 'Evidence paths relative to the migration output folder')
    .action(async (id, options) => print(await bundleEvidence((await Migration.load()).artifacts, id, options)));

  evidence.command('assets <mapping>')
    .description('Check copied file identities and imported or adapted output presence from an output-relative JSON mapping')
    .action(async mapping => {
      const { artifacts } = await Migration.load();
      const input = JSON.parse(await readFile(await artifacts.outputFile(mapping), 'utf8'));
      printContract(await artifacts.assetInventory(input));
    });

  program.command('validate')
    .description('Check the current phase contract without changing migration state')
    .action(async () => printContract(await (await Migration.load()).validate()));

  program.command('handoff')
    .description('Preview the current phase handoff without changing migration state')
    .addOption(new Option('--format <format>', 'Output format').choices(['markdown', 'json']).default('markdown'))
    .action(async ({ format }) => printHandoff(await (await Migration.load()).handoff(), format));

  program.command('advance')
    .description('Apply the current phase contract and record the outcome')
    .addOption(new Option('--phase <phase>', 'Require this phase before attempting the transition').choices(Object.keys(nextPhase)))
    .requiredOption('--actor <name>', 'Person or agent recording the transition')
    .action(async ({ actor, phase }) => {
      const migration = await Migration.load();
      const report = await migration.advance(actor, phase);
      if (report.passed && report.next) {
        try {
          const warning = await autoTrackUsage(migration.artifacts);
          report.usage = await checkpointUsage(migration, report.phase, warning);
        } catch (error) {
          report.usage = { warning: error.message };
        }
      }
      printContract(report);
    });

  program.command('plan').description('Inspect the migration plan')
    .command('review')
    .description('Render the current plan for review without recording approval')
    .addOption(new Option('--format <format>', 'Output format').choices(['markdown', 'json']).default('markdown'))
    .action(async ({ format }) => {
      const review = await (await Migration.load()).reviewPlan();
      if (format === 'json') print(review);
      else console.log(renderPlanReview(review));
    });

  program.command('approve')
    .description('Record explicit developer approval of the current plan revision')
    .requiredOption('--revision <id>', 'Exact plan revision approved by the developer')
    .requiredOption('--actor <name>', 'Developer who approved this revision')
    .option('--digest <sha256>', 'Exact review SHA-256 shown to the developer')
    .option('--accept-content-exceptions', 'Record the developer’s separate approval of the listed substitutions or exclusions')
    .action(async ({ revision, actor, digest, acceptContentExceptions }) =>
      print(await (await Migration.load()).approve(revision, actor, digest, acceptContentExceptions)));

  program.command('resume')
    .description('Inspect the last consistent state and partial files from an open attempt')
    .action(async () => print(await (await Migration.load()).resume()));

  program.command('replan')
    .description('Return to planning or diagnosis and require a new approval')
    .requiredOption('--reason <text>', 'Reason for returning to an earlier phase')
    .requiredOption('--actor <name>', 'Person or agent recording the decision')
    .option('--override-budget', 'Record the developer’s explicit decision to replan beyond the configured budget')
    .action(async ({ reason, actor, overrideBudget }) => print(await (await Migration.load()).replan(reason, actor, Boolean(overrideBudget))));

  const attempt = program.command('attempt').description('Register implementation attempts');

  attempt.command('start')
    .description('Record an implementation attempt before touching destination files')
    .requiredOption('--unit <id>', 'Unit in the approved plan')
    .requiredOption('--actor <name>', 'Person or agent implementing the unit')
    .action(async ({ unit, actor }) => {
      const migration = await Migration.load();
      const record = await migration.start(unit, actor);
      const warning = await autoTrackUsage(migration.artifacts);
      print(warning ? { ...record, usage_warning: warning } : record);
    });

  attempt.command('finish <id>')
    .description('Register the result from attempts/<id>.json in the configured output folder')
    .requiredOption('--actor <name>', 'Person or agent recording the result')
    .action(async (id, { actor }) => print(await (await Migration.load()).finish(id, actor)));

  attempt.command('review-validation <id>')
    .description('Show the final build and test commands and approval digest for the open attempt')
    .action(async id => print(await (await Migration.load()).reviewValidation(id)));

  attempt.command('approve-validation <id>')
    .description('Record developer approval to start the reviewed validation')
    .requiredOption('--digest <sha256>', 'Exact validation digest shown for review')
    .requiredOption('--actor <name>', 'Developer who approved the checks')
    .action(async (id, { actor, digest }) => print(await (await Migration.load()).approveValidation(id, actor, digest)));

  attempt.command('run <id>')
    .description('Run an approved build or test from the open validation attempt')
    .requiredOption('--check <id>', 'Approved technical check ID')
    .requiredOption('--actor <name>', 'Implementing specialist assigned to the attempt')
    .option('--retry-launch', 'Retry the same check once after resolving a launch permission failure')
    .action(async (id, { check, actor, retryLaunch }) => {
      const result = await (await Migration.load()).runCheck(id, check, actor, retryLaunch);
      print(result);
      if (result.outcome !== 'passed') process.exitCode = 1;
    });

  attempt.command('allow-retry')
    .description('Clear a repair block after the developer authorizes another correction')
    .requiredOption('--reason <text>', 'Developer’s reason to resume after the block')
    .requiredOption('--actor <name>', 'Orchestrator recording the developer’s decision')
    .action(async ({ reason, actor }) => print(await (await Migration.load()).allowRetry(reason, actor)));

  attempt.command('abandon <id>')
    .description('Close an incomplete attempt while preserving destination files')
    .requiredOption('--reason <text>', 'Reason for abandoning the attempt')
    .requiredOption('--actor <name>', 'Person or agent recording the decision')
    .option('--reconciled', 'Confirm that partial destination changes were reviewed')
    .action(async (id, { reason, reconciled, actor }) => print(await (await Migration.load()).abandon(id, reason, reconciled, actor)));

  program.command('verification').description('Register the independent equivalence report')
    .command('submit')
    .description('Submit the current candidate report without advancing the migration')
    .requiredOption('--actor <name>', 'Equivalence Verifier')
    .action(async ({ actor }) => print(await (await Migration.load()).submitVerification(actor)));
}
