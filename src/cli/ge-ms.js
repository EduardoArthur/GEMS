import { Command, Option } from 'commander';
import { ideChoices } from '../../tools/installer/lib/ide-config.js';
import { supportedEngines } from '../ge-ms/engine-profiles.js';
import { version } from '../version.js';
import { installGems, profileChoices } from './commands/ge-ms-install.js';
import { registerMigrationCommands } from './commands/ge-ms-migration.js';

export async function runGemsCli(argv = process.argv) {
  const program = new Command();
  const engines = supportedEngines.map(({ id }) => id);

  program
    .name('ge-ms')
    .description('GE-MS (Game Engine Migration System)')
    .version(version);

  for (const [name, description] of [
    ['install', 'Install the GE-MS migration agents in the current destination project'],
    ['reinstall', 'Refresh an existing installation and optionally change its settings']
  ]) {
    program.command(name)
      .description(description)
      .addOption(new Option('--engine <id>', 'Destination engine').choices(engines))
      .addOption(new Option('--ide <id>', 'Assistant integration').choices(ideChoices.map(({ value }) => value)))
      .addOption(new Option('--profile <name>', 'Default validation profile for new migration plans').choices(profileChoices.map(({ value }) => value)))
      .option('-y, --yes', 'Skip prompts and use detected or saved settings')
      .action(options => installGems({ ...options, requireExisting: name === 'reinstall' }));
  }

  registerMigrationCommands(program);

  if (argv.length <= 2) {
    program.outputHelp();
    return;
  }

  await program.parseAsync(argv);
}
