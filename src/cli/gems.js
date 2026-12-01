import { Command, Option } from 'commander';
import { ideChoices } from '../../tools/installer/lib/ide-config.js';
import { supportedEngines } from '../gems/engine-profiles.js';
import { validationProfiles } from '../gems/validation-profiles.js';
import { version } from '../version.js';
import { installGems } from './commands/gems-install.js';
import { registerMigrationCommands } from './commands/gems-migration.js';

export async function runGemsCli(argv = process.argv) {
  const program = new Command();
  const engines = supportedEngines.map(({ id }) => id);

  program
    .name('gems')
    .description('GEMS (Game Engine Migration System)')
    .version(version);

  for (const [name, description] of [
    ['install', 'Install the GEMS migration agents in the current destination project'],
    ['reinstall', 'Refresh an existing installation and optionally change its settings']
  ]) {
    program.command(name)
      .description(description)
      .addOption(new Option('--engine <id>', 'Destination engine').choices(engines))
      .addOption(new Option('--ide <id>', 'Assistant integration').choices(ideChoices.map(({ value }) => value)))
      .addOption(new Option('--profile <name>', 'Default validation profile for new migration plans').choices(validationProfiles))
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
