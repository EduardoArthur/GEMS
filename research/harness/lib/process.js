import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';

const windows = process.platform === 'win32';

export function quoteWindowsArgument(value) {
  const text = String(value);
  if (text && !/[\s"&|<>^%]/.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function killTree(child) {
  if (windows) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    child.kill('SIGKILL');
  }
}

/**
 * Run a process to completion without throwing. Windows `.cmd` and `.bat` files go through the shell
 * because Node refuses to spawn them directly (EINVAL since 20.12.2).
 */
export function runProcess(command, args = [], { cwd, env, input, timeoutMs, stdoutFile } = {}) {
  const started = Date.now();
  const viaShell = windows && /\.(cmd|bat)$/i.test(command);
  return new Promise(resolve => {
    const stdout = [];
    const stderr = [];
    let settled = false;
    let timedOut = false;
    let timer;
    const sink = stdoutFile ? createWriteStream(stdoutFile, { flags: 'a' }) : null;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const done = () => resolve({
        stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'),
        timedOut, durationMs: Date.now() - started, ...result
      });
      if (sink) sink.end(done);
      else done();
    };
    let child;
    try {
      child = viaShell
        ? spawn([command, ...args].map(quoteWindowsArgument).join(' '), { cwd, env, shell: true, windowsHide: true })
        : spawn(command, args, { cwd, env, windowsHide: true });
    } catch (error) {
      finish({ exitCode: null, signal: null, error: error.message, errorCode: error.code });
      return;
    }
    child.stdout.on('data', chunk => {
      stdout.push(chunk);
      sink?.write(chunk);
    });
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.once('error', error => finish({ exitCode: null, signal: null, error: error.message, errorCode: error.code }));
    child.once('close', (exitCode, signal) => finish({ exitCode, signal }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
    if (timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, timeoutMs);
    }
  });
}

export async function mustRun(command, args, options) {
  const result = await runProcess(command, args, options);
  if (result.exitCode !== 0) {
    const detail = (result.error ?? result.stderr ?? result.stdout ?? '').trim().split('\n').slice(-5).join('\n');
    throw new Error(`${command} ${args.join(' ')} failed (${result.errorCode ?? result.exitCode}): ${detail}`);
  }
  return result;
}

/** Locate npm's JavaScript entry next to the running Node so installs use the same Node version. */
export function npmInvocation() {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ].filter(Boolean);
  const script = candidates.find(path => /npm-cli\.js$/.test(path) && existsSync(path));
  if (script) return { command: process.execPath, prefix: [script] };
  return { command: windows ? 'npm.cmd' : 'npm', prefix: [] };
}

/** Environment for child processes: the harness's Node comes first on PATH so agents run GEMS with it. */
export function childEnvironment(extra = {}) {
  const key = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH';
  const separator = windows ? ';' : ':';
  return { ...process.env, [key]: `${dirname(process.execPath)}${separator}${process.env[key] ?? ''}`, ...extra };
}
