import { createClaudeRunner } from './claude.js';
import { createCodexRunner } from './codex.js';
import { createScriptedRunner } from './scripted.js';

/**
 * Every runner exposes the same interface:
 * - version(): the agent CLI version, recorded with the run;
 * - turn({ cwd, prompt, session, logFile, timeoutMs }): one developer message and the agent's complete
 *   response, returning { session, text, usage, cost_usd, exitCode, timedOut, durationMs, error }.
 */
export function createRunner(spec, context) {
  if (spec.agent.runtime === 'codex') return createCodexRunner(spec);
  if (spec.agent.runtime === 'claude') return createClaudeRunner(spec);
  return createScriptedRunner(spec, context);
}
