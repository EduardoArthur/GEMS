import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FileManager } from '../../../tools/installer/lib/file-manager.js';
import { getValidator } from '../../../tools/validator/validator.js';
import { evidenceRunsDirectory } from './evidence-runs.js';
import { fileDigest, inside, sha256 } from '../shared/project-files.js';

export class MigrationArtifacts {
  constructor(projectRoot, outputRoot, config) {
    this.projectRoot = projectRoot;
    this.outputRoot = outputRoot;
    this.config = config;
  }

  static async load(projectRoot) {
    const files = new FileManager();
    const configPath = join(projectRoot, '_ge-ms', '_config', 'project-config.yaml');
    if (!(await files.exists(configPath))) throw new Error('Run ge-ms install in the destination project first.');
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
    return { name, data, digest: sha256(content) };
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

  /** The mapped originals of the given units are unchanged since the scan and present at their targets, byte for byte when copied. */
  async verifyContent(plan, units, authored) {
    const mappings = plan.content_mappings.filter(mapping => mapping.target && units.has(mapping.unit_id));
    if (!mappings.length) return;
    const sourceRoot = await this.verifySource((await this.read('setup')).data);
    const originals = new Map(authored.map(item => [item.id, item]));
    const targets = await this.fingerprints([...new Set(mappings.map(mapping => mapping.target))]);
    const errors = [];
    for (const { source_id: id, target, mode } of mappings) {
      const { path, sha256: digest } = originals.get(id);
      if (await fileDigest(join(sourceRoot, path)).catch(() => null) !== digest) errors.push(`Source content changed since diagnosis: ${path}.`);
      if (!targets[target]) errors.push(`Missing destination for authored content ${id}: ${target}.`);
      else if (mode === 'copy' && targets[target] !== digest) errors.push(`Destination must preserve the original bytes of ${id}: ${target}.`);
    }
    if (errors.length) throw new Error(errors.join('\n'));
  }

  destinationPath(name) {
    const path = resolve(this.projectRoot, name);
    const first = relative(this.projectRoot, path).split(sep)[0].toLowerCase();
    if (isAbsolute(name) || !first || !inside(this.projectRoot, path) || inside(this.outputRoot, path) ||
        ['_ge-ms', '.git'].includes(first)) {
      throw new Error(`Use a destination project file outside GE-MS metadata and output: ${name}.`);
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
          checked.set(path, { digest: sha256(raw), record });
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
