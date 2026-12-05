import { spawn } from 'node:child_process';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { engineAdapter } from './engine-adapters.js';
import { classifyFailure } from './failure-classes.js';
import { recordDirectory } from './output-records.js';

export const technicalKinds = ['build', 'test'];
export const separatedExecution = 'separated-roles';
export const separateEnvironment = 'separate';
export const launchPermissionFailure = 'launch-permission';

const windows = process.platform === 'win32';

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

export function quoteWindowsArgument(value) {
  const text = String(value);
  if (text && !/[\s"&|<>^%]/.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/**
 * Node cannot spawn Windows .cmd and .bat files directly (EINVAL since Node 20.12.2), so they run
 * through the shell with quoted arguments. Everything else is spawned without a shell.
 */
export function spawnPlan(command) {
  const [executable, ...args] = command;
  if (windows && /\.(?:cmd|bat)$/i.test(executable)) {
    return { file: command.map(quoteWindowsArgument).join(' '), args: [], shell: true };
  }
  return { file: executable, args, shell: false };
}

async function failureDetails(path, run, executable, engineSignatures) {
  let log = '';
  try {
    log = await readFile(path, 'utf8');
  } catch {
    log = '';
  }
  return classifyFailure(run, log.slice(-65536), executable, engineSignatures);
}

export async function executeTechnicalCheck(artifacts, run, command, spawnChild = spawn, { directory = 'technical-checks', timeoutMs } = {}) {
  const folder = await recordDirectory(artifacts.outputRoot, directory, true);
  const name = `${run.id}.log`;
  const path = join(folder, name);
  const log = await open(path, 'wx');
  let result;
  try {
    await log.writeFile(`${JSON.stringify({ ...run, command })}\n`);
    const plan = spawnPlan(command);
    result = await new Promise((resolve, reject) => {
      const child = spawnChild(plan.file, plan.args, {
        cwd: artifacts.projectRoot, stdio: ['ignore', log.fd, log.fd], windowsHide: true, shell: plan.shell
      });
      let timer;
      if (timeoutMs) {
        timer = setTimeout(() => child.kill?.(), timeoutMs);
      }
      child.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('close', (exit_code, signal) => {
        clearTimeout(timer);
        resolve({ exit_code, signal });
      });
    }).catch(launchError);
    await log.writeFile(`\n${JSON.stringify(result)}\n`);
  } finally {
    await log.close();
  }
  const [evidence] = await artifacts.evidence([`${directory}/${name}`]);
  const outcome = result.exit_code === 0 ? 'passed' : 'failed';
  const signatures = engineAdapter(artifacts.config?.target_engine).failureSignatures ?? [];
  const details = outcome === 'failed' ? await failureDetails(path, result, command[0], signatures) : {};
  return { ...run, ...result, outcome, ...details, evidence };
}
