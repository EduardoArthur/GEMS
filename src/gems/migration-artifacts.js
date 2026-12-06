import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FileManager } from '../../tools/installer/lib/file-manager.js';
import { getValidator } from '../../tools/validator/validator.js';
import { evidenceRunsDirectory } from './evidence-runs.js';

const inside = (root, path) => {
  const difference = relative(root, path);
  return difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference);
};

async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export class MigrationArtifacts {
  constructor(projectRoot, outputRoot, config) {
    this.projectRoot = projectRoot;
    this.outputRoot = outputRoot;
    this.config = config;
  }

  static async load(projectRoot) {
    const files = new FileManager();
    const configPath = join(projectRoot, '_gems', '_config', 'project-config.yaml');
    if (!(await files.exists(configPath))) throw new Error('Run gems install in the destination project first.');
    const config = await files.readYaml(configPath);
    const root = await realpath(projectRoot);
    const outputRoot = await realpath(resolve(root, config.settings.output_folder));
    if (root === outputRoot || !inside(root, outputRoot)) {
      throw new Error('The configured output folder must resolve inside the destination project.');
    }
    return new MigrationArtifacts(root, outputRoot, config);
  }

  async outputFile(name) {
    if (isAbsolute(name)) throw new Error(`Use a path relative to the output folder: ${name}.`);
    const path = resolve(this.outputRoot, name);
    if (!inside(this.outputRoot, path)) throw new Error(`Path leaves the output folder: ${name}.`);
    let actual;
    try {
      actual = await realpath(path);
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`Missing output artifact: ${name}.`);
      throw error;
    }
    if (!inside(this.outputRoot, actual) || !(await stat(actual)).isFile()) {
      throw new Error(`Expected a file inside the output folder: ${name}.`);
    }
    return actual;
  }

  async read(kind, name = `migration-${kind}.json`) {
    const content = await readFile(await this.outputFile(name));
    let data;
    try {
      data = JSON.parse(content.toString('utf8'));
    } catch {
      throw new Error(`Invalid JSON in ${name}.`);
    }
    if (data?.kind !== kind) throw new Error(`${name} must have kind "${kind}".`);
    const { valid, errors } = (await getValidator()).validate('migration-artifact', data);
    if (!valid) throw new Error(`Invalid ${name}: ${errors.join('; ')}.`);
    return { name, data, digest: createHash('sha256').update(content).digest('hex') };
  }

  async verifySource(setup) {
    if (setup.target_engine !== this.config.target_engine) {
      throw new Error('Setup target engine must match the installed destination engine.');
    }
    let source;
    try {
      source = await realpath(resolve(this.projectRoot, setup.source_path));
      if (!(await stat(source)).isDirectory()) throw new Error();
    } catch {
      throw new Error('The source path must be a readable project directory.');
    }
    if (inside(this.projectRoot, source) || inside(source, this.projectRoot)) {
      throw new Error('Source and destination project directories must not overlap.');
    }
    return source;
  }

  async assetInventory(mapping) {
    if (!Array.isArray(mapping) || !mapping.length || mapping.some(entry =>
      typeof entry?.source !== 'string' || !entry.source || typeof entry.target !== 'string' || !entry.target ||
      !['copy', 'import', 'adapt'].includes(entry.mode))) {
      throw new Error('Use a nonempty asset mapping with source, target, and mode (copy, import, or adapt).');
    }
    const setup = await this.read('setup');
    const sourceRoot = await this.verifySource(setup.data);
    const targets = await this.fingerprints([...new Set(mapping.map(entry => entry.target))]);
    const assets = [];
    for (const { source, target, mode } of mapping) {
      const path = resolve(sourceRoot, source);
      if (isAbsolute(source) || !inside(sourceRoot, path)) throw new Error(`Use an asset path relative to the source project: ${source}.`);
      const actual = await realpath(path);
      if (!inside(sourceRoot, actual) || !(await stat(actual)).isFile()) throw new Error(`Expected a file inside the source project: ${source}.`);
      const sourceDigest = await fileDigest(actual);
      const targetDigest = targets[target];
      let result = 'missing';
      if (targetDigest) {
        result = mode !== 'copy' ? 'present' : sourceDigest === targetDigest ? 'identical' : 'different';
      }
      assets.push({ source, target, mode, source_digest: sourceDigest, target_digest: targetDigest, result });
    }
    return { passed: assets.every(asset => ['present', 'identical'].includes(asset.result)), assets };
  }

  async verifyContent(plan, units, authored) {
    const mappings = plan.content_mappings?.filter(mapping => mapping.target && units.has(mapping.unit_id));
    if (!mappings?.length) return;
    const content = authored ?? (await this.read('diagnosis')).data.authored_content;
    const originals = new Map(content.map(item => [item.id, item]));
    const entries = mappings.map(({ source_id, target, mode }) => ({
      source: originals.get(source_id).path, target, mode: mode === 'exception' ? 'adapt' : mode
    }));
    const { assets } = await this.assetInventory(entries);
    const errors = [];
    for (const [index, asset] of assets.entries()) {
      const original = originals.get(mappings[index].source_id);
      if (asset.source_digest !== original.sha256) errors.push(`Source content changed since diagnosis: ${original.path}.`);
      if (asset.result === 'missing') errors.push(`Missing destination for authored content ${original.id}: ${asset.target}.`);
      if (asset.result === 'different') errors.push(`Destination must preserve the original bytes of ${original.id}: ${asset.target}.`);
    }
    if (errors.length) throw new Error(errors.join('\n'));
  }

  destinationPath(name) {
    const path = resolve(this.projectRoot, name);
    const first = relative(this.projectRoot, path).split(sep)[0].toLowerCase();
    if (isAbsolute(name) || !first || !inside(this.projectRoot, path) || inside(this.outputRoot, path) ||
        ['_gems', '.git'].includes(first)) {
      throw new Error(`Use a destination project file outside GEMS metadata and output: ${name}.`);
    }
    return path;
  }

  async fingerprints(names) {
    const entries = [];
    for (const name of names) {
      const path = this.destinationPath(name);
      let parent = path;
      let actual;
      for (;;) {
        try {
          actual = await realpath(parent);
          break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          parent = dirname(parent);
        }
      }
      const resolved = resolve(actual, relative(parent, path));
      this.destinationPath(relative(this.projectRoot, resolved));
      if (parent !== path) {
        if (!(await stat(actual)).isDirectory()) throw new Error(`Destination file has a non-directory parent: ${name}.`);
        entries.push([name, null]);
      } else {
        if (!(await stat(actual)).isFile()) throw new Error(`Expected a destination file: ${name}.`);
        entries.push([name, await fileDigest(actual)]);
      }
    }
    return Object.fromEntries(entries);
  }

  async evidence(names, report, { checked = new Map(), revision, candidate, allowBundles = true } = {}) {
    const evidence = [];
    const reportPath = report && await this.outputFile(report);
    for (const name of names) {
      const path = await this.outputFile(name);
      if (path === reportPath) throw new Error('Provide evidence separately from the verification report.');
      const bundle = relative(this.outputRoot, path).split(sep)[0] === evidenceRunsDirectory;
      if (bundle) {
        if (!allowBundles) throw new Error('List original evidence files instead of other evidence runs.');
        if (!checked.has(path)) {
          const raw = await readFile(path, 'utf8');
          let record;
          try { record = JSON.parse(raw); } catch { throw new Error(`Invalid evidence run: ${name}.`); }
          if (record?.schema_version !== 1 || !Array.isArray(record.files) || !record.files.length ||
              record.files.some(file => typeof file?.path !== 'string' || !/^[a-f0-9]{64}$/.test(file.digest))) {
            throw new Error(`Invalid evidence run: ${name}.`);
          }
          const originals = await this.evidence(record.files.map(file => file.path), report, { checked, allowBundles: false });
          for (const [index, original] of originals.entries()) {
            if (original.digest !== record.files[index].digest) throw new Error(`Evidence run file changed: ${original.path}.`);
          }
          checked.set(path, { digest: createHash('sha256').update(raw).digest('hex'), record });
        }
        const { record } = checked.get(path);
        if (revision !== undefined && (record.plan_revision !== revision || record.candidate_revision !== candidate)) {
          throw new Error(`Evidence run does not match the approved plan and candidate: ${name}.`);
        }
      } else if (!checked.has(path)) {
        if (!(await stat(path)).size) throw new Error(`Evidence file is empty: ${name}.`);
        checked.set(path, { digest: await fileDigest(path) });
      }
      evidence.push({ path: name, digest: checked.get(path).digest });
    }
    return evidence;
  }
}
