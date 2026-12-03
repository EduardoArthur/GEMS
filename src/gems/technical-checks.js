import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { recordDirectory } from './output-records.js';

export const technicalKinds = ['build', 'test'];
export const separatedExecution = 'separated-roles';
export const launchPermissionFailure = 'launch-permission';

function launchError(error) {
  const permission = ['EPERM', 'EACCES'].includes(error.code);
  return {
    exit_code: null, error: error.message, error_code: error.code,
    failure_kind: permission ? launchPermissionFailure : 'launch',
    ...(permission && {
      guidance: 'The process did not start. Resolve the launch permission in the execution environment. Keep the approved command and candidate, then use --retry-launch once.'
    })
  };
}

export async function executeTechnicalCheck(artifacts, run, command, spawnChild = spawn) {
  const directory = await recordDirectory(artifacts.outputRoot, 'technical-checks', true);
  const name = `${run.id}.log`;
  const log = await open(join(directory, name), 'wx');
  try {
    await log.writeFile(`${JSON.stringify({ ...run, command })}\n`);
    const [executable, ...args] = command;
    const result = await new Promise((resolve, reject) => {
      const child = spawnChild(executable, args, {
        cwd: artifacts.projectRoot, stdio: ['ignore', log.fd, log.fd], windowsHide: true
      });
      child.once('error', reject);
      child.once('close', (exit_code, signal) => resolve({ exit_code, signal }));
    }).catch(launchError);
    await log.writeFile(`\n${JSON.stringify(result)}\n`);
    const [evidence] = await artifacts.evidence([`technical-checks/${name}`]);
    return { ...run, ...result, outcome: result.exit_code === 0 ? 'passed' : 'failed', evidence };
  } finally {
    await log.close();
  }
}
