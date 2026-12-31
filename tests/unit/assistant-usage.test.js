import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { claudeUsage } from '../../src/ge-ms/assistants/claude-usage.js';
import { codexUsage } from '../../src/ge-ms/assistants/codex-usage.js';
import { readLogText } from '../../src/ge-ms/usage/session-logs.js';
import { totalUsage } from '../../src/ge-ms/usage/usage-counters.js';
import { withSandbox } from '../helpers/sandbox.js';

const lines = events => events.map(event => JSON.stringify(event)).join('\n');
const window = (from, to) => ({ from: Date.parse(from), to: Date.parse(to), samples: [], missing: 0 });

async function withEnv(name, value, run) {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

/** A Claude Code project as Claude Code writes it: transcript, subagent transcripts, one line per content block. */
async function claudeProject(path) {
  const target = await realpath(await mkdir(join(path, 'target'), { recursive: true }).then(() => join(path, 'target')));
  const config = join(path, 'claude');
  const project = join(config, 'projects', 'C--target');
  const session = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
  await mkdir(join(project, session, 'subagents'), { recursive: true });
  const usage = (input, read, write, output, thinking) => ({
    input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output,
    output_tokens_details: { thinking_tokens: thinking }, service_tier: 'standard'
  });
  const response = (id, at, tokens, model = 'claude-model') => [0, 1].map(block => ({
    type: 'assistant', sessionId: session, cwd: target, timestamp: at, requestId: `req-${id}`, uuid: `${id}-${block}`,
    isSidechain: false, message: { id, model, role: 'assistant', content: [{ type: 'text', text: '...' }], usage: tokens }
  }));
  await writeFile(join(project, `${session}.jsonl`), lines([
    { type: 'queue-operation', sessionId: session, timestamp: '2026-12-05T10:00:00Z' },
    { type: 'user', sessionId: session, cwd: target, timestamp: '2026-12-05T10:00:01Z', message: { role: 'user', content: 'go' } },
    ...response('msg-1', '2026-12-05T10:00:05Z', usage(10, 1000, 200, 50, 20)),
    ...response('msg-2', '2026-12-05T10:01:05Z', usage(5, 1200, 0, 30, 0)),
    ...response('msg-error', '2026-12-05T10:01:06Z', usage(0, 0, 0, 0, 0), '<synthetic>')
  ]));
  await writeFile(join(project, session, 'subagents', 'agent-a1.jsonl'), lines(
    response('msg-3', '2026-12-05T10:01:10Z', usage(8, 500, 100, 40, 10)).map(event => ({ ...event, isSidechain: true, agentId: 'a1' }))
  ));
  await writeFile(join(project, session, 'subagents', 'agent-a1.meta.json'), '{}');
  return { target, config, file: join(project, `${session}.jsonl`), session };
}

test('reads Claude Code transcripts once per response, with subagents and thinking tokens', async () => {
  await withSandbox(async ({ path }) => {
    const { target, config, file, session } = await claudeProject(path);
    await withEnv('CLAUDE_CONFIG_DIR', config, async () => {
      assert.equal((await claudeUsage.findSessionLogs([session])).get(session), file);
    });
    const ranges = [window('2026-12-05T10:00:00Z', '2026-12-05T10:01:00Z'), window('2026-12-05T10:01:00Z', '2026-12-05T10:02:00Z')];
    await claudeUsage.readSamples(file, target, session, ranges);
    assert.deepEqual(ranges.map(range => range.samples.length), [1, 2]);
    assert.deepEqual(totalUsage(ranges[0].samples), {
      input_tokens: 1210, cached_input_tokens: 1000, output_tokens: 50, reasoning_output_tokens: 20, cache_write_input_tokens: 200, total_tokens: 1260
    });
    assert.equal(totalUsage(ranges[1].samples).total_tokens, 1205 + 30 + 608 + 40);

    const imported = await claudeUsage.collect(file, { source: 'claude-session', from: '2026-12-05T10:01:00Z', to: '2026-12-05T10:02:00Z', projectRoot: target });
    assert.deepEqual([imported.thread_id, imported.samples_with_usage, imported.tokens.total_tokens], [session, 2, 1883]);
    await assert.rejects(claudeUsage.readSamples(file, path, session, ranges), /does not match this session and destination/);
    await assert.rejects(claudeUsage.readSamples(file, target, '11111111-2222-3333-4444-555555555555', ranges), /does not match/);
    await assert.rejects(claudeUsage.collect('-', { source: 'claude-session', from: '2026-12-05T10:00:00Z', to: '2026-12-05T10:01:00Z', projectRoot: target }), /transcript file/);
    await withEnv('CLAUDE_CODE_SESSION_ID', session.toUpperCase(), () => assert.equal(claudeUsage.currentSession(), session));
  }, 'ge-ms-claude-usage');
});

const codexTotals = (input, output) => ({ input_tokens: input, cached_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, cache_write_input_tokens: 0 });
const tokenCount = (at, total, last) => ({ type: 'event_msg', timestamp: at, payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } });

test('counts a Codex session\'s first turn and only a subagent\'s own usage, and finds subagents by parent thread', async () => {
  await withSandbox(async ({ path }) => {
    const target = await realpath(await mkdir(join(path, 'target'), { recursive: true }).then(() => join(path, 'target')));
    const home = join(path, 'codex');
    const day = join(home, 'sessions', '2026', '12', '05');
    await mkdir(day, { recursive: true });
    const main = '019ad000-abcd-7000-8000-000000000001';
    const child = '019ad000-abcd-7000-8000-000000000002';
    const grandchild = '019ad000-abcd-7000-8000-000000000003';
    const other = '019ad000-abcd-7000-8000-000000000004';
    const meta = (id, parent) => ({ type: 'session_meta', payload: { id, cwd: target, ...(parent && { parent_thread_id: parent }) } });
    await writeFile(join(day, `rollout-2026-12-05T10-00-00-${main}.jsonl`), lines([
      meta(main),
      tokenCount('2026-12-05T10:00:10Z', codexTotals(100, 10), codexTotals(100, 10)),
      tokenCount('2026-12-05T10:00:20Z', codexTotals(250, 30), codexTotals(150, 20))
    ]));
    // The subagent's counter starts with 400 inherited input tokens; its own first turn is 50 + 5.
    await writeFile(join(day, `rollout-2026-12-05T10-00-15-${child}.jsonl`), lines([
      meta(child, main),
      tokenCount('2026-12-05T10:00:16Z', codexTotals(450, 45), codexTotals(50, 5))
    ]));
    await writeFile(join(day, `rollout-2026-12-05T10-00-17-${grandchild}.jsonl`), lines([meta(grandchild, child)]));
    await writeFile(join(day, `rollout-2026-12-05T10-00-18-${other}.jsonl`), lines([meta(other)]));

    await withEnv('CODEX_HOME', home, async () => {
      const ranges = [window('2026-12-05T10:00:00Z', '2026-12-05T10:01:00Z')];
      await codexUsage.readSamples((await codexUsage.findSessionLogs([main])).get(main), target, main, ranges);
      // Both turns count: the first one used to be dropped for lack of a previous reading.
      assert.equal(totalUsage(ranges[0].samples).total_tokens, 280);
      const children = await codexUsage.childSessions([main], Date.parse('2026-12-05T10:00:00Z'));
      assert.deepEqual(children.map(item => item.id).sort(), [child, grandchild]);
      const childRanges = [window('2026-12-05T10:00:00Z', '2026-12-05T10:01:00Z')];
      await codexUsage.readSamples(children.find(item => item.id === child).path, target, child, childRanges);
      assert.equal(totalUsage(childRanges[0].samples).total_tokens, 55);
      assert.deepEqual(await codexUsage.childSessions([main], Date.parse('2026-12-09T00:00:00Z')), []);
      // One session can have two logs, for example while Codex archives it: it is still one subagent.
      await writeFile(join(day, `rollout-2026-12-05T10-00-16-${child}.jsonl`), lines([meta(child, main)]));
      assert.deepEqual((await codexUsage.childSessions([main])).map(item => item.id).sort(), [child, grandchild]);
    });

    if (typeof zlib.zstdCompressSync === 'function') {
      const archived = '019ad000-abcd-7000-8000-000000000005';
      await writeFile(join(day, `rollout-2026-12-05T11-00-00-${archived}.jsonl.zst`), zlib.zstdCompressSync(Buffer.from(lines([
        meta(archived), tokenCount('2026-12-05T11:00:10Z', codexTotals(70, 7), codexTotals(70, 7))
      ]))));
      await withEnv('CODEX_HOME', home, async () => {
        const ranges = [window('2026-12-05T11:00:00Z', '2026-12-05T12:00:00Z')];
        await codexUsage.readSamples((await codexUsage.findSessionLogs([archived])).get(archived), target, archived, ranges);
        assert.equal(totalUsage(ranges[0].samples).total_tokens, 77);
      });
    }
  }, 'ge-ms-codex-usage');
});

test('explains how to read a compressed log when neither Node.js nor the system can decompress it', async () => {
  const native = typeof zlib.zstdDecompressSync === 'function';
  const command = spawnSync('zstd', ['--version'], { windowsHide: true }).status === 0;
  if (native || command) return;
  await withSandbox(async ({ path }) => {
    const file = join(path, 'rollout.jsonl.zst');
    await writeFile(file, 'not really compressed');
    await assert.rejects(readLogText(file), /Node\.js 22\.15 or newer, or install the zstd command/);
  }, 'ge-ms-zstd-missing');
});
