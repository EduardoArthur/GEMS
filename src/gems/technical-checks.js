import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { recordDirectory } from './output-records.js';

export const technicalKinds = ['build', 'test'];
export const separatedExecution = 'separated-roles';

export async function executeTechnicalCheck(artifacts, run, command) {
  const directory = await recordDirectory(artifacts.outputRoot, 'technical-checks', true);
  const name = `${run.id}.log`;
  const log = await open(join(directory, name), 'wx');
  try {
    await log.writeFile(`${JSON.stringify({ ...run, command })}\n`);
    const [executable, ...args] = command;
    const result = await new Promise(resolve => {
      const child = spawn(executable, args, {
        cwd: artifacts.projectRoot, stdio: ['ignore', log.fd, log.fd], windowsHide: true
      });
      child.once('error', error => resolve({ exit_code: null, error: error.message }));
      child.once('close', (exit_code, signal) => resolve({ exit_code, signal }));
    });
    await log.writeFile(`\n${JSON.stringify(result)}\n`);
    const [evidence] = await artifacts.evidence([`technical-checks/${name}`]);
    return { ...run, ...result, outcome: result.exit_code === 0 ? 'passed' : 'failed', evidence };
  } finally {
    await log.close();
  }
}
