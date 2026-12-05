import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { contentReport, contentSummary, inventoryFile } from './content.js';
import { coverageReport, coverageSummary, destinationAnnotations, sourceSymbols } from './coverage.js';
import { engineAdapter, engineAdapters } from './engine-adapters.js';
import { describedAdapter, sourceDescriptionFile } from './source-description.js';
import { separateEnvironment, separatedExecution, technicalKinds } from './technical-checks.js';

export const verifiedContent = 'verified';

export const handoffs = {
  diagnosis: {
    next: 'planning', recipient: 'Migration Planner',
    artifacts: ['migration-setup.json', 'migration-environment.json', 'migration-diagnosis.json'],
    checks: 'Project setup, a passing environment check, source directory, diagnosis coverage, reference scenarios, and unresolved blockers.'
  },
  planning: {
    next: 'implementation', recipient: 'Engine Specialist',
    artifacts: ['migration-plan.json'],
    checks: 'Accepted diagnosis, unit dependencies and paths, mandatory equivalence criteria, and approval of the exact plan.'
  },
  implementation: {
    next: 'verification', recipient: 'Equivalence Verifier',
    artifacts: ['migration-plan.json', 'attempts/<id>.json'],
    checks: 'Current passing attempts for all units, technical evidence, and matching candidate files.'
  },
  verification: {
    next: 'complete', recipient: 'Developer',
    artifacts: ['migration-verification.json'],
    checks: 'Matching plan and candidate, results for all criteria, and evidence for passing results.'
  }
};

export const nextPhase = Object.fromEntries(Object.entries(handoffs).map(([phase, { next }]) => [phase, next]));

export function passedAttempts(units, attempts) {
  const byUnit = new Map(units.map(unit => [unit.id, unit]));
  const latest = new Map(attempts.map(attempt => [attempt.unit_id, attempt]));
  const checked = new Map();
  function current(id) {
    if (checked.has(id)) return checked.get(id);
    const attempt = latest.get(id);
    const passed = attempt?.status === 'passed' && byUnit.get(id).depends_on.every(dependency => {
      const accepted = current(dependency);
      return accepted && accepted.id === attempt.dependencies?.[dependency];
    });
    checked.set(id, passed ? attempt : null);
    return checked.get(id);
  }
  for (const unit of units) current(unit.id);
  return checked;
}

export function changedPaths(before, after) {
  return Object.keys(before).filter(path => before[path] !== after[path]);
}

function indexBy(items, field, label) {
  const index = new Map(items.map(item => [item[field], item]));
  if (index.size !== items.length) throw new Error(`Duplicate ${label} IDs.`);
  return index;
}

export function unitScope(units, unitId) {
  const byId = new Map(units.map(unit => [unit.id, unit]));
  const scope = new Set();
  function collect(id) {
    if (scope.has(id)) return;
    scope.add(id);
    for (const dependency of byId.get(id).depends_on) collect(dependency);
  }
  collect(unitId);
  return scope;
}

/**
 * Digest of everything that defines a unit's work. A replanned unit with the same digest and carried
 * dependencies keeps its passed attempt.
 */
export function unitDigests(plan) {
  return Object.fromEntries(plan.units.map(unit => {
    const mappings = (plan.content_mappings ?? []).filter(mapping => mapping.unit_id === unit.id)
      .sort((a, b) => a.source_id.localeCompare(b.source_id));
    const body = {
      id: unit.id, description: unit.description ?? null, depends_on: [...unit.depends_on].sort(), paths: [...unit.paths].sort(),
      technical_checks: unit.technical_checks, content_mappings: mappings,
      playable: unit.id === plan.playable_validation_unit, final: unit.id === plan.final_validation_unit
    };
    return [unit.id, createHash('sha256').update(JSON.stringify(body)).digest('hex')];
  }));
}

function validateEnvironmentReference(check, environment, unitId) {
  if (check.command) {
    throw new Error(`Check ${check.id} in unit ${unitId} declares a command. Put the command in migration-environment.json and reference it with "uses", so environment fixes do not require a new plan.`);
  }
  if (!check.uses) throw new Error(`Reference an environment ${check.kind} check with "uses" in check ${check.id} of unit ${unitId}.`);
  const entry = environment?.checks.find(item => item.id === check.uses);
  if (!entry) throw new Error(`Check ${check.id} uses ${check.uses}, which is missing from migration-environment.json.`);
  if (entry.kind !== check.kind) throw new Error(`Check ${check.id} is a ${check.kind} check but uses the ${entry.kind} check ${check.uses}.`);
}

function validateUnits({ units, final_validation_unit: finalId, playable_validation_unit: playableId }, artifacts, separateRoles, newPlan, environment) {
  const indexed = indexBy(units, 'id', 'unit');
  const active = new Set();
  const visited = new Set();
  function visit(id) {
    if (!indexed.has(id)) throw new Error(`Unknown unit dependency: ${id}.`);
    if (active.has(id)) throw new Error(`Cyclic unit dependency: ${id}.`);
    if (visited.has(id)) return;
    active.add(id);
    for (const dependency of indexed.get(id).depends_on) visit(dependency);
    active.delete(id);
    visited.add(id);
  }
  for (const unit of units) {
    visit(unit.id);
    indexBy(unit.technical_checks, 'id', `technical check in unit ${unit.id}`);
    if (unit.id !== finalId && !unit.paths.length) throw new Error(`Unit ${unit.id} must declare destination paths.`);
    const paths = unit.paths.map(path => artifacts.destinationPath(path));
    if (new Set(paths).size !== paths.length) throw new Error(`Duplicate destination paths in unit ${unit.id}.`);
  }
  if (newPlan && !playableId) throw new Error('Declare an early playable validation unit before approving this plan.');
  if (!finalId) {
    if (playableId) throw new Error('A playable validation unit requires a separate final validation unit.');
    if (separateRoles) throw new Error('Declare a final validation unit before approving this plan.');
    return;
  }

  const final = indexed.get(finalId);
  if (!final) throw new Error(`Unknown final validation unit: ${finalId}.`);
  if (unitScope(units, finalId).size !== units.length) {
    throw new Error(`Final validation unit ${finalId} must depend on every other unit, directly or indirectly.`);
  }
  if (playableId) {
    if (playableId === finalId || !indexed.has(playableId)) {
      throw new Error('The playable validation unit must exist and be distinct from final validation.');
    }
    const setup = unitScope(units, playableId);
    for (const unit of units) {
      if (!setup.has(unit.id) && !unitScope(units, unit.id).has(playableId)) {
        throw new Error(`Unit ${unit.id} must depend on playable validation unit ${playableId} before expanding the migration.`);
      }
    }
  }

  for (const unit of units) {
    for (const check of unit.technical_checks) {
      if (!check.kind) throw new Error(`Declare a kind for check ${check.id} in unit ${unit.id}.`);
      const technical = technicalKinds.includes(check.kind);
      if (technical && unit.id !== finalId) {
        throw new Error(`Schedule ${check.kind} check ${check.id} only in final validation.`);
      }
      if (check.kind === 'playable-observation' && (unit.id !== playableId || check.command)) {
        throw new Error('The playable observation belongs to the first playable unit and uses no executable check command.');
      }
      const smoke = check.kind === 'playable-observation' && check.uses;
      if (!technical && check.uses && !smoke) throw new Error(`Only build, test and playable checks may use environment checks: ${check.id}.`);
      if (technical && environment !== undefined) validateEnvironmentReference(check, environment, unit.id);
      if (smoke && environment !== undefined && environment.checks.find(item => item.id === check.uses)?.kind !== 'smoke') {
        throw new Error(`Playable check ${check.id} uses ${check.uses}, which must be a smoke check in migration-environment.json.`);
      }
      if (separateRoles && technical && !check.command && !check.uses) throw new Error(`Give validation check ${check.id} an executable command.`);
      if (separateRoles && !technical && check.command) throw new Error(`Only build and test checks may declare commands: ${check.id}.`);
    }
    if (unit.id === playableId && unit.technical_checks.filter(check => check.kind === 'playable-observation').length !== 1) {
      throw new Error(`Playable unit ${unit.id} must include exactly one playable observation.`);
    }
  }
  for (const kind of technicalKinds) {
    const count = final.technical_checks.filter(check => check.kind === kind).length;
    if ((playableId && count !== 1) || count === 0) {
      throw new Error(`Final validation unit ${finalId} must include ${playableId ? 'exactly' : 'at least'} one ${kind} check.`);
    }
  }
}

function validateContent(plan, inventory, criteria, artifacts) {
  if (!inventory || !plan.content_mappings) {
    throw new Error('Record authored_content in diagnosis and content_mappings in the plan. Use empty arrays only when no authored content is in scope.');
  }
  const originals = indexBy(inventory, 'id', 'authored content');
  const mappings = indexBy(plan.content_mappings, 'source_id', 'content mapping');
  const units = new Map(plan.units.map(unit => [unit.id, new Set(unit.paths.map(path => artifacts.destinationPath(path)))]));
  for (const { source_id: id, unit_id: unit, mode, target, criterion_id: criterion } of mappings.values()) {
    if (!originals.has(id)) throw new Error(`Unknown authored content in plan: ${id}.`);
    if (!units.has(unit)) throw new Error(`Unknown unit for authored content ${id}: ${unit}.`);
    if (target && !units.get(unit).has(artifacts.destinationPath(target))) {
      throw new Error(`Declare the target for authored content ${id} in the paths of unit ${unit}.`);
    }
    if (mode !== 'exception' && !criteria.get(criterion)?.required) {
      throw new Error(`Authored content ${id} must reference a required equivalence criterion.`);
    }
  }
  const missing = [...originals.keys()].filter(id => !mappings.has(id));
  if (missing.length) throw new Error(`Missing mappings for authored content: ${missing.join(', ')}.`);
  if (plan.playable_validation_unit) {
    const early = unitScope(plan.units, plan.playable_validation_unit);
    for (const kind of new Set(inventory.map(item => item.kind))) {
      const preserved = inventory.filter(item => item.kind === kind)
        .map(item => mappings.get(item.id)).filter(mapping => mapping.mode !== 'exception');
      if (preserved.length && !preserved.some(item => early.has(item.unit_id))) {
        throw new Error(`The playable validation unit must include preserved original content of kind ${kind} or depend on its migration.`);
      }
    }
  }
}

export class MigrationContracts {
  constructor(artifacts) {
    this.artifacts = artifacts;
  }

  /** The approved plan's content policy, or the installed one before approval. */
  usesInventory(state) {
    const policy = state.approval ? state.approval.content_policy : this.artifacts.config.content_policy;
    return policy === verifiedContent;
  }

  /** Provenance and binding of the original content in the destination, for the plan's mappings. */
  async contentReport(state, planData) {
    const { authored, excluded } = await this.authoredContent(state);
    return contentReport({
      artifacts: this.artifacts, engineId: this.artifacts.config.target_engine, authored, excluded,
      mappings: planData.content_mappings ?? [], baseline: state.destination_baseline ?? null
    });
  }

  /** Source functions and events with a `src:` counterpart in the destination. Reported, not enforced. */
  async coverageReport(state) {
    const { data: inventory } = await this.inventory(state);
    const setup = await this.artifacts.read('setup');
    const sourceRoot = await this.artifacts.verifySource(setup.data);
    const outputFolder = relative(this.artifacts.projectRoot, this.artifacts.outputRoot).split(sep).join('/');
    const { adapter } = await this.sourceAdapter(setup.data.source_engine).catch(() => ({ adapter: null }));
    const symbols = await sourceSymbols(sourceRoot, inventory.scripts ?? [], adapter ?? inventory.source_engine ?? setup.data.source_engine);
    return coverageReport(symbols, await destinationAnnotations(this.artifacts.projectRoot, outputFolder));
  }

  /**
   * The adapter for the source engine: the built-in one, or one built from ${sourceDescriptionFile} for an
   * engine GEMS has no adapter for. `adapter` is null while such an engine is not described yet.
   */
  async sourceAdapter(engineId) {
    if (engineAdapters.some(adapter => adapter.id === engineId)) return { adapter: engineAdapter(engineId), description: null };
    let description;
    try {
      description = await this.artifacts.read('source-description', sourceDescriptionFile);
    } catch (error) {
      if (/Missing output artifact/.test(error.message)) return { adapter: null, description: null };
      throw error;
    }
    if (description.data.engine !== engineId) {
      throw new Error(`${sourceDescriptionFile} describes ${description.data.engine}, but the setup names ${engineId} as the source engine.`);
    }
    return { adapter: describedAdapter(description.data), description };
  }

  /** A source engine without an adapter must be described, and the inventory must come from that description. */
  async describedSource(state, setup) {
    const { adapter, description } = await this.sourceAdapter(setup.source_engine);
    if (!adapter) {
      throw new Error(`GEMS has no adapter for the source engine ${setup.source_engine}. Describe it in ${sourceDescriptionFile} (template: _gems/migration/templates/source-description.json), then run gems source scan.`);
    }
    if (!description) return;
    if (state.source_inventory?.description !== description.digest) {
      throw new Error(`${sourceDescriptionFile} changed after the source scan, or the scan did not use it. Run gems source scan again.`);
    }
    // Each declared language must match some source file: a wrong extension would hide scripts from coverage.
    const { data: inventory } = await this.inventory(state);
    const extensions = new Set(Object.keys(inventory.files ?? {}).map(file => /\.[^./\\]+$/.exec(file)?.[0].toLowerCase()));
    const unmatched = description.data.languages.flatMap(entry => entry.extensions).filter(extension => !extensions.has(extension.toLowerCase()));
    if (unmatched.length) {
      throw new Error(`No source file has the extensions declared in ${sourceDescriptionFile}: ${unmatched.join(', ')}. Fix them, or remove the language; a game without text scripts declares no languages and explains why in notes.`);
    }
  }

  /** True when the destination has a recipe for this route (the installer copies the routes into the destination). */
  async routeRecipe(sourceEngine) {
    const file = join(this.artifacts.projectRoot, '_gems', 'migration', 'recipes', `${sourceEngine}-to-${this.artifacts.config.target_engine}.md`);
    return Boolean(await stat(file).catch(() => null));
  }

  /** The route mapping a plan references must still be the content the plan recorded. */
  async verifyRouteMapping(mapping) {
    const content = await readFile(await this.artifacts.outputFile(mapping.file));
    if (createHash('sha256').update(content).digest('hex') !== mapping.sha256) {
      throw new Error(`${mapping.file} changed after the plan referenced it. Record its new sha256 in route_mapping, in a new plan revision.`);
    }
  }

  async inventory(state) {
    if (!state.source_inventory) throw new Error('Run gems source scan to inventory the original content before handing off the diagnosis.');
    let raw;
    try {
      raw = await readFile(await this.artifacts.outputFile(inventoryFile));
    } catch {
      throw new Error(`${inventoryFile} is missing. Run gems source scan.`);
    }
    const digest = createHash('sha256').update(raw).digest('hex');
    if (digest !== state.source_inventory.digest) throw new Error(`${inventoryFile} changed after the scan. Run gems source scan again.`);
    return { data: JSON.parse(raw.toString('utf8')), digest };
  }

  /**
   * Authored content in scope. With the content policy, the source inventory is the reference: the diagnosis
   * may omit authored_content to take every scanned item, and anything left out must be in excluded_content.
   */
  async authoredContent(state, diagnosisData) {
    const data = diagnosisData ?? (await this.artifacts.read('diagnosis')).data;
    if (!this.usesInventory(state)) return { authored: data.authored_content, excluded: [] };
    const { data: inventory, digest } = await this.inventory(state);
    const excluded = data.excluded_content ?? [];
    const listed = data.authored_content ?? inventory.authored_content.map(({ id, kind, path, sha256 }) => ({ id, kind, path, sha256 }));
    for (const item of listed) {
      if (inventory.files?.[item.path] !== item.sha256) {
        throw new Error(`Authored content ${item.id} does not match the scanned source file ${item.path}.`);
      }
    }
    const known = new Set([...listed, ...inventory.authored_content].map(item => item.id));
    const unknown = excluded.filter(item => !known.has(item.id)).map(item => item.id);
    if (unknown.length) throw new Error(`Unknown excluded content: ${unknown.join(', ')}.`);
    const excludedIds = new Set(excluded.map(item => item.id));
    const listedIds = new Set(listed.map(item => item.id));
    const uncovered = inventory.authored_content.filter(item => !listedIds.has(item.id) && !excludedIds.has(item.id)).map(item => item.id);
    if (uncovered.length) {
      const more = uncovered.length > 10 ? ` and ${uncovered.length - 10} more` : '';
      throw new Error(`Scanned original content is neither in authored_content nor in excluded_content: ${uncovered.slice(0, 10).join(', ')}${more}.`);
    }
    return { authored: listed.filter(item => !excludedIds.has(item.id)), excluded, inventory: digest };
  }

  async diagnosis(state) {
    const setup = await this.artifacts.read('setup');
    await this.artifacts.verifySource(setup.data);
    const diagnosis = await this.artifacts.read('diagnosis');
    if (diagnosis.data.blockers.length) throw new Error(diagnosis.data.blockers.join('\n'));
    if (!state.diagnosis && !diagnosis.data.reference_scenarios?.length) {
      throw new Error('Record at least one reproducible reference scenario before handing off the diagnosis.');
    }
    if (!state.diagnosis && this.usesInventory(state)) await this.describedSource(state, setup.data);
    const content = this.usesInventory(state) ? await this.authoredContent(state, diagnosis.data) : null;
    if (!state.diagnosis && !content && this.artifacts.config.execution_policy === separatedExecution && !diagnosis.data.authored_content) {
      throw new Error('Record authored_content in diagnosis. Use an empty array only when no authored content is in scope.');
    }
    if (!state.diagnosis && this.artifacts.config.environment_policy === separateEnvironment) {
      const environment = await this.artifacts.read('environment');
      const check = state.environment_check;
      if (check?.digest !== environment.digest) {
        throw new Error('Run gems env check for the current migration-environment.json before planning.');
      }
      if (!check.passed) {
        throw new Error(`The environment check failed for ${check.failures.join(', ')}. Fix the machine or migration-environment.json and run gems env check again.`);
      }
    }
    const input = { setup: setup.digest, diagnosis: diagnosis.digest, source_revision: diagnosis.data.source_revision };
    if (setup.data.validation_profile) input.validation_profile = setup.data.validation_profile;
    if (content) input.inventory = content.inventory;
    if (state.diagnosis && (input.setup !== state.diagnosis.setup || input.diagnosis !== state.diagnosis.diagnosis ||
        (state.diagnosis.inventory && input.inventory !== state.diagnosis.inventory))) {
      throw new Error('Setup or diagnosis changed. Run gems replan to review the new inputs.');
    }
    return input;
  }

  async plan(state, approved = true) {
    if (!state.diagnosis) throw new Error('Complete the diagnosis phase first.');
    const diagnosis = await this.diagnosis(state);
    const plan = await this.artifacts.read('plan');
    if (diagnosis.validation_profile && plan.data.validation_profile !== diagnosis.validation_profile) {
      throw new Error(`Use the ${diagnosis.validation_profile} validation profile confirmed in migration setup.`);
    }
    const policy = approved ? state.approval?.execution_policy : this.artifacts.config.execution_policy;
    const strict = policy === separatedExecution;
    const newPlan = !approved && strict && (state.phase === 'planning' || state.approval?.digest !== plan.digest);
    let environment;
    if (newPlan && this.artifacts.config.environment_policy === separateEnvironment) {
      environment = (await this.artifacts.read('environment')).data;
    }
    validateUnits(plan.data, this.artifacts, strict, newPlan, environment);
    if (plan.data.route_mapping) {
      await this.verifyRouteMapping(plan.data.route_mapping);
    } else if (newPlan) {
      const sourceEngine = (await this.artifacts.read('setup')).data.source_engine;
      if (!(await this.routeRecipe(sourceEngine))) {
        throw new Error(`No recipe exists for the route from ${sourceEngine}. Write the route mapping from _gems/migration/templates/route-mapping.md into the output folder and reference it in the plan as route_mapping with its file and sha256.`);
      }
    }
    const criteria = indexBy(plan.data.criteria, 'id', 'criterion');
    if (newPlan || plan.data.playable_validation_unit || plan.data.content_mappings) {
      const { authored } = await this.authoredContent(state);
      validateContent(plan.data, authored, criteria, this.artifacts);
      if (approved && plan.data.content_mappings.some(item => item.mode === 'exception') &&
          !state.approval?.content_exceptions_accepted) {
        throw new Error('The developer must explicitly approve the authored content exceptions.');
      }
    }
    if (!plan.data.criteria.some(criterion => criterion.required)) {
      throw new Error('The plan must include at least one mandatory equivalence criterion.');
    }
    if (approved && (state.approval?.revision !== plan.data.revision || state.approval?.digest !== plan.digest)) {
      throw new Error('The current plan revision and content require approval.');
    }
    return plan;
  }

  async implementation(state) {
    const plan = await this.plan(state);
    if (state.repair_block) throw new Error(state.repair_block.reason);
    if (state.replan_request) throw new Error(`Replanning requested by ${state.replan_request.actor}: ${state.replan_request.reason}`);
    if (state.attempts.some(attempt => attempt.status === 'started')) throw new Error('An implementation attempt is still open.');
    const passed = passedAttempts(plan.data.units, state.attempts);
    const pending = plan.data.units.filter(unit => !passed.get(unit.id));
    if (pending.length) throw new Error(`Units without a passed current attempt: ${pending.map(unit => unit.id).join(', ')}.`);
    const accepted = new Set([...passed.values()].map(attempt => attempt.id));
    const attempts = state.attempts.filter(attempt => accepted.has(attempt.id));
    const expected = Object.create(null);
    for (const attempt of attempts) {
      const report = await this.artifacts.read('implementation', attempt.result.path);
      if (report.digest !== attempt.result.digest || attempt.plan_digest !== plan.digest) {
        throw new Error(`Attempt ${attempt.id} is stale. Review the implementation before proceeding.`);
      }
      for (const stored of attempt.evidence ?? []) {
        const [current] = await this.artifacts.evidence([stored.path]);
        if (current.digest !== stored.digest) throw new Error(`Technical evidence changed: ${stored.path}.`);
      }
      Object.assign(expected, attempt.files);
    }
    const changed = changedPaths(expected, await this.artifacts.fingerprints(Object.keys(expected)));
    if (changed.length) throw new Error(`Candidate files changed after implementation: ${changed.join(', ')}.`);
    const last = attempts.at(-1);
    const candidate = { attempt_id: last.id, revision: last.candidate_revision };
    if (!this.usesInventory(state)) return { plan, candidate };
    const content = await this.contentReport(state, plan.data);
    const blockers = [];
    if (content.baseline_known && content.new_media) blockers.push(`New media not mapped from the original: ${content.new_media_paths.join(', ')}.`);
    if (content.missing) blockers.push(`Mapped original content is missing: ${content.missing_targets.join(', ')}.`);
    if (content.unbound) blockers.push(`Original content is copied but nothing uses it: ${content.unbound_targets.join(', ')}.`);
    if (blockers.length) throw new Error(blockers.join('\n'));
    const coverage = coverageSummary(await this.coverageReport(state));
    return { plan, candidate, content: contentSummary(content), coverage };
  }

  async verificationReport(state) {
    const { plan, candidate } = await this.implementation(state);
    const report = await this.artifacts.read('verification');
    const data = report.data;
    if (data.plan_revision !== plan.data.revision || data.attempt_id !== candidate.attempt_id ||
        data.candidate_revision !== candidate.revision) {
      throw new Error('Verification does not match the approved plan and current candidate attempt.');
    }
    return { plan, candidate, report };
  }

  async verification(state) {
    const { plan, candidate, report } = await this.verificationReport(state);
    if (state.approval.execution_policy === separatedExecution && state.verification_submission?.digest !== report.digest) {
      throw new Error('The Equivalence Verifier must submit this exact report before delivery.');
    }
    const data = report.data;
    const criteria = indexBy(plan.data.criteria, 'id', 'criterion');
    const results = indexBy(data.results, 'criterion_id', 'criterion result');
    const blockers = [];
    const evidence = [];
    const checked = new Map();
    for (const id of results.keys()) {
      if (!criteria.has(id)) blockers.push(`Unknown criterion result: ${id}.`);
    }
    for (const [id, criterion] of criteria) {
      const result = results.get(id);
      if (!result) {
        blockers.push(`Missing result for criterion ${id}.`);
        continue;
      }
      if (criterion.required && result.outcome !== 'passed') {
        blockers.push(`Mandatory criterion ${id}: ${result.outcome}.`);
      }
      if (result.outcome === 'passed' && !result.evidence.length) {
        blockers.push(`Missing evidence for passed criterion ${id}.`);
      }
      try {
        const files = await this.artifacts.evidence(result.evidence, report.name, {
          checked, revision: plan.data.revision, candidate: candidate.revision
        });
        evidence.push({ criterion_id: id, files });
      } catch (error) {
        blockers.push(`Criterion ${id}: ${error.message}`);
      }
    }
    if (blockers.length) throw new Error(blockers.join('\n'));
    return { verification: { path: report.name, digest: report.digest }, candidate, evidence };
  }

  async check(state) {
    const { phase } = state;
    try {
      if (phase === 'complete') {
        const current = await this.verification(state);
        if (current.verification.digest !== state.verification.digest ||
            JSON.stringify(current.evidence) !== JSON.stringify(state.evidence)) {
          throw new Error('The recorded delivery report or evidence changed after completion.');
        }
        return { phase, passed: true, blockers: [] };
      }

      let details;
      if (phase === 'diagnosis') details = { diagnosis: await this.diagnosis(state) };
      if (phase === 'planning') await this.plan(state);
      if (phase === 'implementation') {
        const { candidate, content, coverage } = await this.implementation(state);
        details = { candidate, ...(content && { content_report: content }), ...(coverage && { coverage_report: coverage }) };
      }
      if (phase === 'verification') details = await this.verification(state);
      if (!nextPhase[phase]) throw new Error(`Unknown migration phase: ${phase}.`);
      return { phase, next: nextPhase[phase], passed: true, blockers: [], details };
    } catch (error) {
      return { phase, next: nextPhase[phase], passed: false, blockers: error.message.split('\n') };
    }
  }
}
