import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { mustRun, npmInvocation, runProcess } from './process.js';

const exists = path => access(path).then(() => true, () => false);

/** Name a build gives its CLI, its agents' prefix and, after an underscore, its installation folder. */
export const buildName = entry => basename(entry, '.js');

/** The CLI of a build. Commits before the rename to GE-MS, such as the baseline, ship it as `gems`. */
async function cliEntry(root) {
  for (const file of ['ge-ms.js', 'gems.js']) {
    const entry = join(root, 'bin', file);
    if (await exists(entry)) return entry;
  }
  throw new Error(`No GE-MS entry in ${join(root, 'bin')}.`);
}

async function git(repository, args) {
  return (await mustRun('git', ['-C', repository, ...args])).stdout.trim();
}

/** Check out one commit into a plain directory without touching the source repository's index or worktrees. */
async function extractCommit(repository, sha, directory) {
  await mustRun('git', ['clone', '--quiet', '--no-checkout', '--no-hardlinks', repository, directory]);
  await mustRun('git', ['-C', directory, '-c', 'advice.detachedHead=false', 'checkout', '--quiet', sha]);
  await rm(join(directory, '.git'), { recursive: true, force: true });
}

async function installDependencies(directory) {
  const npm = npmInvocation();
  await mustRun(npm.command, [...npm.prefix, 'install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: directory });
}

/**
 * Resolve the GE-MS build under test. A git ref is extracted once per commit into the cache, so every
 * run of an experiment uses identical files. A local path is used as is and records whether it was dirty.
 */
export async function prepareGems(gems, cacheDirectory) {
  if (gems.path) {
    const entry = await cliEntry(gems.path);
    if (!(await exists(join(gems.path, 'node_modules')))) await installDependencies(gems.path);
    const head = await runProcess('git', ['-C', gems.path, 'rev-parse', 'HEAD']);
    const status = await runProcess('git', ['-C', gems.path, 'status', '--porcelain']);
    return {
      source: 'path', root: gems.path, entry, ref: null,
      sha: head.exitCode === 0 ? head.stdout.trim() : null,
      dirty: status.exitCode === 0 ? status.stdout.trim().length > 0 : null
    };
  }
  const sha = await git(gems.repository, ['rev-parse', '--verify', `${gems.ref}^{commit}`]);
  const root = join(cacheDirectory, sha);
  const ready = join(root, '.harness-ready');
  if (!(await exists(ready))) {
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    await extractCommit(gems.repository, sha, root);
    await installDependencies(root);
    await writeFile(ready, `${sha}\n`);
  }
  return { source: 'ref', root, entry: await cliEntry(root), ref: gems.ref, sha, dirty: false };
}
