import { runProcess, childEnvironment } from '../process.js';
import { fromCodex, sumUsage } from './usage.js';

/** Parse `codex exec --json` JSONL: thread id, final agent message and per-turn usage. */
export function parseCodexStream(stdout) {
  let session = null;
  let text = null;
  let failed = false;
  const usages = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === 'thread.started') session = event.thread_id ?? session;
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') text = event.item.text ?? text;
    if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      if (event.type === 'turn.failed') failed = true;
      usages.push(fromCodex(event.usage));
    }
    if (event.type === 'error') failed = true;
  }
  return { session, text, failed, usage: usages.length ? sumUsage(usages) : null };
}

function configArguments(agent) {
  const entries = { ...agent.config };
  if (agent.effort) entries.model_reasoning_effort = agent.effort;
  if (agent.sandbox) entries.sandbox_mode = agent.sandbox;
  return Object.entries(entries).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]);
}

export function codexArguments(agent, cwd, session) {
  const common = ['--json', '--skip-git-repo-check', ...(agent.model ? ['-m', agent.model] : []), ...configArguments(agent), ...agent.extraArgs];
  return session
    ? ['exec', 'resume', ...common, session, '-']
    : ['exec', ...common, '-C', cwd, '-'];
}

export function createCodexRunner(spec) {
  const { agent } = spec;
  return {
    name: 'codex',
    async version() {
      const result = await runProcess(agent.command, ['--version']);
      return result.exitCode === 0 ? result.stdout.trim() : null;
    },
    async turn({ cwd, prompt, session, logFile, timeoutMs }) {
      const result = await runProcess(agent.command, codexArguments(agent, cwd, session), {
        cwd, env: childEnvironment(), input: prompt, timeoutMs, stdoutFile: logFile
      });
      const parsed = parseCodexStream(result.stdout);
      return {
        session: parsed.session ?? session, text: parsed.text, usage: parsed.usage, cost_usd: null,
        exitCode: result.exitCode, timedOut: result.timedOut, durationMs: result.durationMs,
        error: result.error ?? (parsed.failed || result.exitCode !== 0 ? result.stderr.trim().split('\n').slice(-5).join('\n') : null)
      };
    }
  };
}
