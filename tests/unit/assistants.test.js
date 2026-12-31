import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistant, assistants, usageReaders } from '../../src/ge-ms/assistants.js';
import { usageSources } from '../../src/ge-ms/usage/token-usage.js';
import { ideChoices } from '../../tools/installer/lib/ide-config.js';

test('describes every assistant integration by data, with a known agent format', () => {
  assert.deepEqual(ideChoices.map(choice => choice.value), assistants.map(item => item.id));
  for (const item of assistants) {
    assert.equal(assistant(item.id), item);
    if (item.agents) {
      assert.ok(['toml', 'markdown'].includes(item.agentFormat), item.id);
      assert.ok(item.extension && item.instructions, item.id);
    }
  }
  assert.equal(assistant('unknown'), null);
  assert.equal(assistant('none').instructions, undefined);
});

test('gives every usage reader the same interface and unique stream types', () => {
  for (const { id, usage } of usageReaders) {
    assert.ok(usage.label && usage.sources.length, id);
    for (const method of ['validSession', 'currentSession', 'findSessionLogs', 'readSamples', 'collect']) {
      assert.equal(typeof usage[method], 'function', `${id}.${method}`);
    }
  }
  const sources = usageSources.map(([source]) => source);
  assert.deepEqual(sources, [...new Set(sources)]);
});

test('reads the current Codex session from its environment variable', () => {
  const { usage } = assistant('codex');
  const previous = process.env.CODEX_THREAD_ID;
  try {
    process.env.CODEX_THREAD_ID = 'ABCDEF01-2345-6789-ABCD-EF0123456789';
    assert.equal(usage.currentSession(), 'abcdef01-2345-6789-abcd-ef0123456789');
    process.env.CODEX_THREAD_ID = 'not-a-thread';
    assert.equal(usage.currentSession(), null);
  } finally {
    if (previous === undefined) delete process.env.CODEX_THREAD_ID;
    else process.env.CODEX_THREAD_ID = previous;
  }
});
