import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import yaml from 'js-yaml';

const schemaDir = fileURLToPath(new URL('./schema/', import.meta.url));
const schemaNames = ['agent', 'workflow', 'migration-artifact', 'engine-profile'];

const formatError = ({ instancePath, message, params }) => `${instancePath || '(root)'}: ${message} ${JSON.stringify(params)}`;

/** Validates GE-MS definitions (YAML) and migration records (JSON) against the schemas in `schema/`. */
class SchemaValidator {
  constructor() {
    this.ajv = new Ajv({ allErrors: true, strict: false });
    addFormats(this.ajv);
    this.schemas = new Map();
  }

  async load() {
    for (const name of schemaNames) {
      this.schemas.set(name, this.ajv.compile(JSON.parse(await readFile(join(schemaDir, `${name}.schema.json`), 'utf8'))));
    }
  }

  validate(schemaName, data) {
    const validator = this.schemas.get(schemaName);
    if (!validator) throw new Error(`Unknown schema: ${schemaName}`);
    const valid = validator(data);
    return { valid, errors: valid ? [] : validator.errors.map(formatError) };
  }

  async validateFile(schemaName, file) {
    let data;
    try {
      data = yaml.load(await readFile(file, 'utf8'));
    } catch (error) {
      return { file, valid: false, errors: [`Failed to load YAML: ${error.message}`] };
    }
    return { file, ...this.validate(schemaName, data) };
  }

  async validateDirectory(schemaName, dir, pattern) {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return Promise.all(entries.filter(entry => entry.isFile() && pattern.test(entry.name))
      .map(entry => this.validateFile(schemaName, join(entry.parentPath ?? entry.path, entry.name))));
  }
}

let validatorPromise;

/** The shared validator: the schemas are compiled once per process. */
export function getValidator() {
  validatorPromise ??= (async () => {
    const validator = new SchemaValidator();
    await validator.load();
    return validator;
  })();
  return validatorPromise;
}
