import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeArguments, parseClaudeStream } from '../../research/harness/lib/runners/claude.js';
import { codexArguments, parseCodexStream } from '../../research/harness/lib/runners/codex.js';
import { fromClaude, sumUsage, totalTokens } from '../../research/harness/lib/runners/usage.js';
import { quoteWindowsArgument } from '../../research/harness/lib/process.js';

const jsonl = events => events.map(event => JSON.stringify(event)).join('\n');

test('reads the thread, final message and usage from codex exec --json', () => {
  const parsed = parseCodexStream(jsonl([
    { type: 'thread.started', thread_id: '019a-thread' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { type: 'reasoning', text: 'thinking' } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'Plan r1 is ready.' } },
    { type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 800, output_tokens: 90 } }
  ]) + '\nnot json\n');
  assert.equal(parsed.session, '019a-thread');
  assert.equal(parsed.text, 'Plan r1 is ready.');
  assert.equal(parsed.failed, false);
  assert.deepEqual(parsed.usage, { input_total: 1200, input_cached: 800, input_cache_write: null, output: 90, reasoning: null });
  assert.equal(totalTokens(parsed.usage), 1290);
  assert.equal(parseCodexStream(jsonl([{ type: 'turn.failed', usage: {} }])).failed, true);
});

test('builds codex exec arguments for a new and a resumed session', () => {
  const agent = { model: 'm', effort: 'high', sandbox: 'workspace-write', config: { 'features.x': true }, extraArgs: ['--ephemeral'] };
  const first = codexArguments(agent, 'C:/run/target', null);
  assert.deepEqual(first.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
  assert.ok(first.includes('model_reasoning_effort="high"'));
  assert.ok(first.includes('sandbox_mode="workspace-write"'));
  assert.ok(first.includes('features.x=true'));
  assert.deepEqual(first.slice(-3), ['-C', 'C:/run/target', '-']);
  const resumed = codexArguments(agent, 'C:/run/target', 'thread-1');
  assert.deepEqual(resumed.slice(0, 2), ['exec', 'resume']);
  assert.deepEqual(resumed.slice(-2), ['thread-1', '-']);
  assert.ok(!resumed.includes('-C'));
});

test('reads the session, result, usage and cost from claude stream-json', () => {
  const parsed = parseClaudeStream(jsonl([
    { type: 'system', subtype: 'init', session_id: 's-1' },
    { type: 'assistant', session_id: 's-1', message: { content: [] } },
    {
      type: 'result', subtype: 'success', session_id: 's-1', is_error: false, result: 'Done.', total_cost_usd: 0.42,
      usage: { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 50 }
    }
  ]));
  assert.equal(parsed.session, 's-1');
  assert.equal(parsed.text, 'Done.');
  assert.equal(parsed.cost_usd, 0.42);
  assert.deepEqual(parsed.usage, { input_total: 1210, input_cached: 1000, input_cache_write: 200, output: 50, reasoning: null });
  assert.equal(parseClaudeStream('').failed, true);
  assert.deepEqual(claudeArguments({ model: null, permissionMode: 'acceptEdits', extraArgs: [] }, 's-1'),
    ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--resume', 's-1']);
});

test('keeps a usage field unknown unless every record reports it', () => {
  const sum = sumUsage([fromClaude({ input_tokens: 1, output_tokens: 2 }), { input_total: 5, input_cached: null, input_cache_write: null, output: 1, reasoning: 3 }]);
  assert.equal(sum.input_total, 6);
  assert.equal(sum.output, 3);
  assert.equal(sum.reasoning, null);
  assert.equal(totalTokens(sumUsage([])), null);
});

test('quotes Windows shell arguments only when needed', () => {
  assert.equal(quoteWindowsArgument('exec'), 'exec');
  assert.equal(quoteWindowsArgument('C:/Program Files/x'), '"C:/Program Files/x"');
  assert.equal(quoteWindowsArgument('a"b'), '"a\\"b"');
});
