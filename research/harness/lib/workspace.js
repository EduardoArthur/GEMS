import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import yaml from 'js-yaml';
import { buildName } from './ge-ms-version.js';
import { childEnvironment, mustRun, runProcess } from './process.js';

const identity = ['-c', 'user.name=ge-ms-harness', '-c', 'user.email=harness@localhost', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
const engineCaches = {
  'godot-4': ['.godot'],
  'unity-6': ['Library', 'Temp', 'Logs', 'obj'],
  'unreal-5': ['Intermediate', 'Saved', 'DerivedDataCache']
};

/** Folders a build installs into. Commits before the rename to GE-MS, and the runs recorded with them, use `_gems`. */
export const installFolders = ['_ge-ms', '_gems'];

/** Destination folders left out of the measures. Another engine's cache name is an ordinary folder there. */
export const targetCaches = engine => ['.git', ...installFolders, ...(engineCaches[engine] ?? [])];

const toPosix = path => path.split(sep).join('/');

function excluded(root, path, names) {
  return toPosix(relative(root, path)).split('/').some(segment => names.has(segment));
}

async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** SHA-256 of every regular file under root, keyed by POSIX relative path. */
export async function hashTree(root, exclude = []) {
  const names = new Set(exclude);
  const files = {};
  async function walk(directory) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (names.has(entry.name)) continue;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files[toPosix(relative(root, path))] = await fileDigest(path);
    }
  }
  await walk(root);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}

export async function git(directory, args, options = {}) {
  return mustRun('git', ['-C', directory, ...identity, ...args], options);
}

async function commitAll(directory, message) {
  await git(directory, ['add', '-A']);
  await git(directory, ['commit', '-q', '--allow-empty', '--no-verify', '-m', message]);
  return (await git(directory, ['rev-parse', 'HEAD'])).stdout.trim();
}

/**
 * Create an isolated run: a snapshot of the source, the destination template, a git baseline,
 * and GE-MS installed from the build under test.
 */
export async function prepareWorkspace(spec, gemsBuild, runDirectory) {
  await mkdir(runDirectory, { recursive: true });
  const sourceDir = spec.source.copy ? join(runDirectory, 'source') : spec.source.path;
  if (spec.source.copy) {
    const names = new Set(spec.source.exclude);
    await cp(spec.source.path, sourceDir, {
      recursive: true, filter: path => !excluded(spec.source.path, path, names)
    });
  }
  const targetDir = join(runDirectory, 'target');
  if (spec.target.template) await cp(spec.target.template, targetDir, { recursive: true });
  else await mkdir(targetDir, { recursive: true });

  const sourceManifest = await hashTree(sourceDir, spec.source.exclude);
  await git(targetDir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  await commitAll(targetDir, 'harness: destination template');

  const env = childEnvironment();
  const install = await runProcess(process.execPath, [
    gemsBuild.entry, 'install', '--yes', '--engine', spec.target.engine,
    '--ide', spec.install.ide, '--profile', spec.install.profile
  ], { cwd: targetDir, env });
  await writeFile(join(runDirectory, 'ge-ms-install.log'), `${install.stdout}\n${install.stderr}`);
  if (install.exitCode !== 0) throw new Error(`GE-MS install failed (${install.exitCode}). See ${join(runDirectory, 'ge-ms-install.log')}.`);

  const configPath = join(targetDir, `_${buildName(gemsBuild.entry)}`, '_config', 'project-config.yaml');
  const config = yaml.load(await readFile(configPath, 'utf8'));
  if (spec.install.communicationLanguage) {
    config.settings.communication_language = spec.install.communicationLanguage;
    await writeFile(configPath, yaml.dump(config));
  }
  const baseline = await commitAll(targetDir, 'harness: GE-MS installed');
  const baselineFiles = await hashTree(targetDir, [...targetCaches(spec.target.engine), config.settings.output_folder]);
  return { sourceDir, targetDir, sourceManifest, baseline, baselineFiles, outputFolder: config.settings.output_folder };
}

/** Lines and files changed in the destination since the baseline, excluding GE-MS metadata. */
export async function destinationDiff(targetDir, baseline, outputFolder) {
  await git(targetDir, ['add', '-A']);
  const { stdout } = await git(targetDir, [
    'diff', '--cached', '--numstat', baseline, '--', '.', ...installFolders.map(folder => `:(exclude)${folder}`), `:(exclude)${outputFolder}`
  ]);
  let insertions = 0;
  let deletions = 0;
  let binary = 0;
  const files = stdout.split('\n').filter(Boolean).map(line => {
    const [added, removed, path] = line.split('\t');
    if (added === '-') binary++;
    else {
      insertions += Number(added);
      deletions += Number(removed);
    }
    return path;
  });
  await git(targetDir, ['commit', '-q', '--allow-empty', '--no-verify', '-m', 'harness: run result']);
  return { files_changed: files.length, binary_files: binary, insertions, deletions };
}
