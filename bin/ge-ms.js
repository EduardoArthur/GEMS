#!/usr/bin/env node

import { runGemsCli } from '../src/cli/ge-ms.js';

try {
  await runGemsCli(process.argv);
} catch (error) {
  console.error(`GE-MS: ${error.message}`);
  process.exitCode = 1;
}
