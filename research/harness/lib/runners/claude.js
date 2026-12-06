import { runProcess, childEnvironment } from '../process.js';
import { fromClaude } from './usage.js';

/** Parse `claude -p --output-format stream-json --verbose`: session id, final result, usage and cost. */
export function parseClaudeStream(stdout) {
  let session = null;
  let result = null;
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.session_id) session = event.session_id;
    if (event.type === 'result') result = event;
  }
  return {
    session,
    text: typeof result?.result === 'string' ? result.result : null,
    usage: fromClaude(result?.usage),
    cost_usd: Number.isFinite(result?.total_cost_usd) ? result.total_cost_usd : null,
    failed: !result || result.is_error === true
  };
}

export function claudeArguments(agent, session) {
  return [
    '-p', '--output-format', 'stream-json', '--verbose',
    ...(agent.model ? ['--model', agent.model] : []),
    ...(agent.permissionMode ? ['--permission-mode', agent.permissionMode] : []),
    ...(session ? ['--resume', session] : []),
    ...agent.extraArgs
  ];
}

export function createClaudeRunner(spec) {
  const { agent } = spec;
  return {
    name: 'claude',
    async version() {
      const result = await runProcess(agent.command, ['--version']);
      return result.exitCode === 0 ? result.stdout.trim() : null;
    },
    async turn({ cwd, prompt, session, logFile, timeoutMs }) {
      const result = await runProcess(agent.command, claudeArguments(agent, session), {
        cwd, env: childEnvironment(), input: prompt, timeoutMs, stdoutFile: logFile
      });
      const parsed = parseClaudeStream(result.stdout);
      return {
        session: parsed.session ?? session, text: parsed.text, usage: parsed.usage, cost_usd: parsed.cost_usd,
        exitCode: result.exitCode, timedOut: result.timedOut, durationMs: result.durationMs,
        error: result.error ?? (parsed.failed || result.exitCode !== 0 ? result.stderr.trim().split('\n').slice(-5).join('\n') : null)
      };
    }
  };
}
