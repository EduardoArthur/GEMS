import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import zlib from 'node:zlib';

/**
 * Assistant session logs are JSON lines, sometimes compressed with zstd once the session is archived
 * (`.jsonl.zst`). Node 22.15 and later decompress zstd natively; older versions use the `zstd` command.
 */
export const sessionLogPattern = /\.jsonl(?:\.zst)?$/i;

export async function readLogText(path) {
  const bytes = await readFile(path);
  if (!/\.zst$/i.test(path)) return bytes.toString('utf8');
  if (typeof zlib.zstdDecompressSync === 'function') return zlib.zstdDecompressSync(bytes).toString('utf8');
  const result = spawnSync('zstd', ['-dc', path], { maxBuffer: 1024 * 1024 * 1024, windowsHide: true });
  if (result.status === 0) return result.stdout.toString('utf8');
  throw new Error('This session log is compressed (.zst). Run GEMS with Node.js 22.15 or newer, or install the zstd command.');
}

/** Parsed JSON lines; lines that are not JSON are skipped. */
export async function readLogEvents(path) {
  const events = [];
  for (const line of (await readLogText(path)).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line.replace(/^﻿/, '')));
    } catch {
      // A line cut by a running session is skipped.
    }
  }
  return events;
}
