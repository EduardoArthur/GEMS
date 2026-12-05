import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contentReportFile, contentSummary, inventoryFile, scanSource, transferContent } from './content.js';
import { coverageReportFile, coverageSummary } from './coverage.js';
import { engineAdapter, engineAdapters } from './engine-adapters.js';
import { languages } from './languages.js';
import { sourceDescriptionFile } from './source-description.js';
import { checkEnvironment, readEnvironment, resolveCheck } from './environment.js';
import { reasonSignature } from './failure-classes.js';
import { runQuickChecks } from './quick-checks.js';
import { MigrationArtifacts } from './migration-artifacts.js';
import { MigrationContracts, changedPaths, handoffs, passedAttempts, unitDigests, unitScope } from './migration-contracts.js';
import { MigrationState } from './migration-state.js';
import { nextAction } from './next-action.js';
import {
  executeTechnicalCheck, launchPermissionFailure, separateEnvironment, separatedExecution, technicalKinds
} from './technical-checks.js';

const coordinator = 'gems-orchestrator';
const verifier = 'gems-equivalence-verifier';
const separatesRoles = state => state.approval?.execution_policy === separatedExecution;
const separatesEnvironment = state => state.approval?.environment_policy === separateEnvironment;
const incrementalValidation = 'incremental';
const validatesIncrementally = state => state.approval?.validation_policy === incrementalValidation;
const verifiedContent = 'verified';
const verifiesContent = state => state.approval?.content_policy === verifiedContent;
const defaultSmokeBudget = 3;
const maxFailedAttempts = 3;

function requireActor(actor, expected) {
  if (actor !== expected) throw new Error(`This action belongs to ${expected}.`);
}

function currentRuns(attempt) {
  return new Map(attempt.check_runs?.map(run => [run.check_id, run]));
}

function launchWasDenied(run) {
  return run?.failure_kind === launchPermissionFailure ||
    (run?.outcome === 'failed' && /^spawn\b.*\b(?:EPERM|EACCES)\b/i.test(run.error ?? ''));
}

function quickSummary(result) {
  return {
    passed: result.passed, errors: result.errors, warnings: result.warnings,
    commands_run: result.commands_run, commands_cached: result.commands_cached,
    rules: [...new Set(result.issues.map(issue => issue.rule).filter(Boolean))]
  };
}

function environmentBlocker(block) {
  return `Environment failure in ${block.check_id ?? block.unit_id}: ${block.reason} Fix the machine or migration-environment.json, then run gems env check. Replanning does not change the environment.`;
}

/**
 * Count unsuccessful attempts per unit. With a failure signature, the same failure seen again after a
 * correction blocks immediately instead of waiting for the attempt limit.
 */
function repairStateAfter(state, attempt, signature) {
  const counts = state.repair_counts ?? {};
  const id = attempt.unit_id;
  if (attempt.status === 'passed') {
    const reset = Object.hasOwn(counts, id) ? { repair_counts: { ...counts, [id]: 0 } } : {};
    if (state.failure_signatures?.[id]) reset.failure_signatures = { ...state.failure_signatures, [id]: {} };
    return reset;
  }
  const previous = state.attempts.filter(item => item.unit_id === id && item.status !== 'started');
  const recent = previous.slice(previous.findLastIndex(item => item.status === 'passed') + 1);
  const count = (Object.hasOwn(counts, id) ? counts[id] : recent.length) + 1;
  const denied = [...currentRuns(attempt).values()].find(launchWasDenied);
  let signatures;
  let repeated = false;
  if (signature) {
    const seen = state.failure_signatures?.[id] ?? {};
    repeated = (seen[signature] ?? 0) >= 1;
    signatures = { ...state.failure_signatures, [id]: { ...seen, [signature]: (seen[signature] ?? 0) + 1 } };
  }
  let reason;
  if (denied) {
    reason = `Launch of ${denied.check_id} was denied (${denied.error_code ?? denied.error}). Resolve the execution environment before continuing.`;
  } else if (repeated) {
    reason = `The same failure repeated in ${id} after a correction (signature ${signature}). Review the cause with the developer before another attempt.`;
  } else if (count >= maxFailedAttempts) {
    reason = `Stopped after ${count} unsuccessful attempts for ${id}. Review the cause before another correction.`;
  }
  return {
    repair_counts: { ...counts, [id]: count },
    ...(signatures && { failure_signatures: signatures }),
    ...(reason && { repair_block: { unit_id: id, attempt_id: attempt.id, reason } })
  };
}

/**
 * Keep the passed attempts of units whose definition did not change in the new plan, provided their
 * dependencies are kept too. Everything else is implemented again.
 */
function carryAttempts(carryover, plan, digests) {
  if (!carryover?.unit_digests) return [];
  const previous = new Map(carryover.attempts.map(attempt => [attempt.unit_id, attempt]));
  const units = new Map(plan.data.units.map(unit => [unit.id, unit]));
  const carried = new Map();
  const visit = id => {
    if (carried.has(id)) return carried.get(id);
    carried.set(id, null);
    const unit = units.get(id);
    const attempt = previous.get(id);
    const keep = unit && attempt && carryover.unit_digests[id] === digests[id] &&
      unit.depends_on.every(dependency => attempt.dependencies?.[dependency] === visit(dependency)?.id);
    const value = keep ? {
      ...attempt, plan_revision: plan.data.revision, plan_digest: plan.digest,
      carried_from: { revision: carryover.revision, plan_digest: attempt.plan_digest }
    } : null;
    carried.set(id, value);
    return value;
  };
  return plan.data.units.map(unit => visit(unit.id)).filter(Boolean);
}

export class Migration {
  static async load(projectRoot = process.cwd()) {
    const artifacts = await MigrationArtifacts.load(projectRoot);
    return new Migration(artifacts);
  }

  constructor(artifacts, executeCheck = executeTechnicalCheck) {
    this.artifacts = artifacts;
    this.state = new MigrationState(artifacts.projectRoot);
    this.contracts = new MigrationContracts(artifacts);
    this.executeCheck = executeCheck;
  }

  async status(summary = false) {
    const { state, sequence } = await this.state.current();
    const contract = await this.contracts.check(state);
    if (!summary) return { ...state, sequence, contract };
    const { phase, approval, candidate, attempts, replan_request, repair_block, environment_block, environment_check } = state;
    const open = attempts.find(attempt => attempt.status === 'started');
    const launch_block = open && [...currentRuns(open).values()].find(launchWasDenied);
    return {
      phase, sequence, plan_revision: approval?.revision ?? null, candidate, replan_request, repair_block, launch_block,
      environment_block, replan_count: state.replan_count ?? 0,
      environment_check: environment_check && { passed: environment_check.passed, failures: environment_check.failures },
      attempts: attempts.map(({ id, unit_id, status, carried_from }) => ({ id, unit_id, status, ...(carried_from && { carried: true }) })),
      contract: { passed: contract.passed, next: contract.next, blockers: contract.blockers }
    };
  }

  async history(phase) {
    const events = await this.state.history();
    return phase ? events.filter(event => event.phase === phase) : events;
  }

  async validate() {
    return this.contracts.check((await this.state.current()).state);
  }

  async handoff() {
    const { state, sequence } = await this.state.current();
    const report = await this.contracts.check(state);
    const handoff = handoffs[state.phase];
    const candidate = report.details?.candidate ?? state.candidate;
    const attempt = state.attempts.find(item => item.id === candidate?.attempt_id);
    const records = (handoff?.artifacts ?? []).filter(name =>
      name !== 'migration-environment.json' || this.artifacts.config.environment_policy === separateEnvironment);
    return {
      phase: report.phase,
      next: report.next,
      sequence,
      passed: report.passed,
      blockers: report.blockers,
      recipient: handoff?.recipient,
      artifacts: [...new Set([...records, ...(attempt?.evidence ?? []).map(file => file.path)])],
      checks: handoff?.checks ?? 'Integrity of the recorded delivery and evidence.'
    };
  }

  async advance(actor, expectedPhase) {
    const current = await this.state.current();
    if (separatesRoles(current.state)) requireActor(actor, coordinator);
    if (expectedPhase && current.state.phase !== expectedPhase) {
      throw new Error(`Expected the ${expectedPhase} phase, but the current phase is ${current.state.phase}. Run gems status.`);
    }
    const report = await this.contracts.check(current.state);
    if (!report.next && report.passed) return report;
    if (!report.passed) {
      await this.state.commit(current, current.state, { type: 'advance-blocked', actor, blockers: report.blockers });
      return report;
    }
    const state = { ...current.state, ...report.details, phase: report.next };
    await this.state.commit(current, state, { type: 'phase-advanced', actor, next: report.next, ...report.details });
    return report;
  }

  /** Verify the environment record and record the result. A passing check clears an environment block. */
  async checkEnvironment(actor) {
    const result = await checkEnvironment(this.artifacts);
    const current = await this.state.current();
    const failures = result.results.filter(item => item.outcome !== 'passed').map(item => item.id);
    const record = { digest: result.digest, passed: result.passed, failures, sequence: current.sequence + 1 };
    const cleared = result.passed ? current.state.environment_block : undefined;
    await this.state.commit(current, { ...current.state, environment_check: record, ...(cleared && { environment_block: undefined }) }, {
      type: 'environment-checked', actor, check: { ...record, results: result.results }, ...(cleared && { cleared_block: cleared })
    });
    return { passed: result.passed, failures, results: result.results, ...(cleared && { cleared_block: cleared.check_id ?? cleared.unit_id }) };
  }

  async verifyContent(state, planData, units) {
    const { authored } = await this.contracts.authoredContent(state);
    return this.artifacts.verifyContent(planData, units, authored);
  }

  /** Inventory the source deterministically and record the inventory digest. */
  async scanSource(actor) {
    const setup = await this.artifacts.read('setup');
    const sourceRoot = await this.artifacts.verifySource(setup.data);
    const { adapter, description } = await this.contracts.sourceAdapter(setup.data.source_engine);
    if (!adapter) {
      throw new Error(`GEMS has no adapter for the source engine ${setup.data.source_engine}. Describe it in ${sourceDescriptionFile} (template: _gems/migration/templates/source-description.json), then run gems source scan.`);
    }
    const inventory = await scanSource(sourceRoot, setup.data.source_engine, adapter);
    const content = `${JSON.stringify(inventory, null, 2)}\n`;
    await writeFile(join(this.artifacts.outputRoot, inventoryFile), content);
    const digest = createHash('sha256').update(content).digest('hex');
    const current = await this.state.current();
    const record = { digest, revision: inventory.source_revision, totals: inventory.totals, ...(description && { description: description.digest }) };
    await this.state.commit(current, { ...current.state, source_inventory: record }, { type: 'source-scanned', actor, inventory: record });
    const kinds = {};
    for (const item of inventory.authored_content) kinds[item.kind] = (kinds[item.kind] ?? 0) + 1;
    return {
      inventory: inventoryFile, source_revision: inventory.source_revision, totals: inventory.totals, kinds,
      unused: inventory.authored_content.filter(item => !item.used).map(item => item.path).slice(0, 20)
    };
  }

  /** Copy the open attempt's mapped originals into the destination. */
  async transferAssets(actor) {
    const { state } = await this.state.current();
    const open = state.attempts.find(attempt => attempt.status === 'started');
    if (!open) throw new Error('Open the attempt of the unit that owns the content first.');
    if (separatesRoles(state)) requireActor(actor, open.actor);
    const plan = await this.contracts.plan(state);
    const { authored } = await this.contracts.authoredContent(state);
    const setup = await this.artifacts.read('setup');
    const sourceRoot = await this.artifacts.verifySource(setup.data);
    const mappings = (plan.data.content_mappings ?? []).filter(mapping => mapping.unit_id === open.unit_id && mapping.mode !== 'exception' && mapping.target);
    const result = await transferContent({
      artifacts: this.artifacts, engineId: this.artifacts.config.target_engine, sourceRoot, mappings,
      originals: new Map(authored.map(item => [item.id, item]))
    });
    const latest = await this.state.current();
    await this.state.commit(latest, latest.state, { type: 'assets-transferred', actor, attempt_id: open.id, counts: result.counts });
    return result;
  }

  /** Register new resources in the destination's project records, for engines that keep a registry (GameMaker). */
  async registerProject(actor) {
    const adapter = engineAdapter(this.artifacts.config.target_engine);
    if (!adapter.register) {
      return { registered_resources: [], registered_events: [], note: 'This destination engine discovers resources from the file system; nothing to register.' };
    }
    const result = await adapter.register(this.artifacts.projectRoot);
    const current = await this.state.current();
    await this.state.commit(current, current.state, {
      type: 'project-registered', actor, resources: result.registered_resources.length, events: result.registered_events.length
    });
    return result;
  }

  /** Symbol coverage report, written to the output folder as evidence. */
  async coverageCheck(actor) {
    const { state } = await this.state.current();
    const report = await this.contracts.coverageReport(state);
    await writeFile(join(this.artifacts.outputRoot, coverageReportFile), `${JSON.stringify(report, null, 2)}\n`);
    const latest = await this.state.current();
    await this.state.commit(latest, latest.state, { type: 'coverage-checked', actor, ...coverageSummary(report) });
    return { ...report, report: coverageReportFile };
  }

  /** Provenance and binding report, written to the output folder as evidence. */
  async contentCheck(actor) {
    const { state } = await this.state.current();
    const plan = await this.contracts.plan(state, state.phase !== 'planning');
    const report = await this.contracts.contentReport(state, plan.data);
    await writeFile(join(this.artifacts.outputRoot, contentReportFile), `${JSON.stringify(report, null, 2)}\n`);
    const latest = await this.state.current();
    await this.state.commit(latest, latest.state, { type: 'content-checked', actor, trigger: 'command', ...contentSummary(report) });
    return { ...report, report: contentReportFile, passed: !(report.baseline_known && report.new_media) && !report.unbound && !report.missing };
  }

  /** The next action, role and commands, derived from the recorded state. */
  async next() {
    const { state } = await this.state.current();
    const contract = await this.contracts.check(state);
    const config = this.artifacts.config;
    const exists = name => this.artifacts.outputFile(name).then(() => true, () => false);
    const facts = {
      state, contract,
      setupExists: await exists('migration-setup.json'),
      diagnosisExists: await exists('migration-diagnosis.json'),
      lead: `gems-${config.engine_specialists?.find(entry => entry.action === 'implement')?.id ?? 'engine-specialist'}`,
      environment: { required: false },
      inventory: { required: state.phase === 'diagnosis' && this.contracts.usesInventory(state), recorded: Boolean(state.source_inventory) },
      plan: null
    };
    if (state.phase === 'diagnosis' && config.environment_policy === separateEnvironment) {
      const record = await readEnvironment(this.artifacts).catch(() => null);
      facts.environment = { required: true, current: Boolean(record) && state.environment_check?.digest === record.digest, passed: Boolean(state.environment_check?.passed) };
    }
    // A source engine without an adapter is described first; a route without a recipe is mapped with the plan.
    const setup = facts.setupExists ? await this.artifacts.read('setup').catch(() => null) : null;
    if (state.phase === 'diagnosis' && setup && facts.inventory.required && !engineAdapters.some(adapter => adapter.id === setup.data.source_engine)) {
      facts.sourceDescription = {
        required: true, recorded: await exists(sourceDescriptionFile), engine: setup.data.source_engine, languages: languages.map(language => language.id)
      };
    }
    if (state.phase === 'planning' && setup) facts.routeMapping = { required: !(await this.contracts.routeRecipe(setup.data.source_engine)) };
    if (state.phase === 'planning' || state.phase === 'implementation') {
      try {
        facts.plan = { data: (await this.contracts.plan(state, state.phase === 'implementation')).data };
      } catch (error) {
        facts.plan = { error: error.message.split('\n')[0] };
      }
    }
    return nextAction(facts);
  }

  async optionalEnvironment() {
    try {
      return (await readEnvironment(this.artifacts)).data;
    } catch {
      return null;
    }
  }

  async runQuick(files) {
    return runQuickChecks({
      artifacts: this.artifacts, engineId: this.artifacts.config.target_engine, files,
      environment: await this.optionalEnvironment(), execute: this.executeCheck
    });
  }

  /**
   * Level 0 validation: static project checks plus the environment record's quick commands, over the open
   * attempt's paths or the given files. Records the outcome without changing the migration state.
   */
  async quickCheck(actor, files = []) {
    const { state } = await this.state.current();
    const open = state.attempts.find(attempt => attempt.status === 'started');
    let targets = files;
    if (!targets.length) {
      if (!open) throw new Error('Open an attempt or name the files to check.');
      const plan = await this.contracts.plan(state);
      targets = plan.data.units.find(unit => unit.id === open.unit_id).paths;
    }
    for (const file of targets) this.artifacts.destinationPath(file);
    const result = await this.runQuick(targets);
    const latest = await this.state.current();
    await this.state.commit(latest, latest.state, {
      type: 'quick-check', actor, attempt_id: open?.id ?? null, trigger: 'command', ...quickSummary(result)
    });
    return result;
  }

  async reviewPlan() {
    const { state } = await this.state.current();
    const { data, digest } = await this.contracts.plan(state, false);
    return { plan: data, digest };
  }

  async approve(revision, actor, reviewedDigest, acceptContentExceptions = false) {
    const current = await this.state.current();
    if (current.state.phase !== 'planning') throw new Error('Plan approval is only available in the planning phase.');
    const plan = await this.contracts.plan(current.state, false);
    if (revision !== plan.data.revision) throw new Error(`The current plan revision is ${plan.data.revision}.`);
    const { execution_policy: policy, environment_policy: environmentPolicy } = this.artifacts.config;
    if ((reviewedDigest !== undefined || policy === separatedExecution) && reviewedDigest !== plan.digest) {
      throw new Error('The plan changed after it was displayed. Run gems plan review and obtain a fresh approval.');
    }
    if (revision === current.state.replace_plan_revision) throw new Error('Use a new revision to address the specialist’s replan request.');
    const exceptions = plan.data.content_mappings?.some(item => item.mode === 'exception');
    if (exceptions && (!acceptContentExceptions || reviewedDigest !== plan.digest)) {
      throw new Error('Review the authored content exceptions and explicitly approve them with --accept-content-exceptions and the review digest.');
    }
    const approval = { revision, digest: plan.digest, actor };
    if (exceptions) approval.content_exceptions_accepted = true;
    if (policy === separatedExecution) approval.execution_policy = policy;
    if (environmentPolicy === separateEnvironment) approval.environment_policy = environmentPolicy;
    if (this.artifacts.config.validation_policy === incrementalValidation) approval.validation_policy = incrementalValidation;
    if (this.artifacts.config.content_policy === verifiedContent) approval.content_policy = verifiedContent;
    approval.unit_digests = unitDigests(plan.data);
    const carried = carryAttempts(current.state.carryover, plan, approval.unit_digests);
    const attempts = current.state.carryover ? carried : current.state.attempts;
    await this.state.commit(current, { ...current.state, approval, attempts, replace_plan_revision: undefined }, {
      type: 'plan-approved', actor, approval, carried_units: carried.map(attempt => attempt.unit_id)
    });
    const summary = Object.fromEntries(Object.entries(approval).filter(([key]) => key !== 'unit_digests'));
    return current.state.carryover ? { ...summary, carried_units: carried.map(attempt => attempt.unit_id) } : summary;
  }

  async replan(reason, actor, overrideBudget = false) {
    const current = await this.state.current();
    const { state } = current;
    if (state.phase === 'diagnosis') throw new Error('Diagnosis is already the current phase.');
    if (separatesRoles(state)) requireActor(actor, coordinator);
    if (state.environment_block) throw new Error(environmentBlocker(state.environment_block));
    if (state.repair_block) throw new Error(state.repair_block.reason);
    if (state.attempts.some(attempt => attempt.status === 'started')) {
      throw new Error('Resolve the open attempt before replanning. Run gems resume.');
    }
    const budget = this.artifacts.config.max_replans;
    const count = state.replan_count ?? 0;
    if (Number.isInteger(budget) && count >= budget && !overrideBudget) {
      throw new Error(`The replanning budget (${budget}) is used up. Show the developer the previous replans with gems history and record their explicit decision with --override-budget.`);
    }
    let diagnosis;
    try {
      diagnosis = await this.contracts.diagnosis(state);
      // The next plan follows the installed content policy: it needs a current source inventory.
      const next = { ...state, approval: null };
      if (this.contracts.usesInventory(next)) {
        await this.contracts.authoredContent(next);
      } else if (this.artifacts.config.execution_policy === separatedExecution) {
        const { data } = await this.artifacts.read('diagnosis');
        if (!data.authored_content) diagnosis = undefined;
      }
    } catch {
      // Changed or missing inputs require a new diagnosis before a new plan can be approved.
      diagnosis = undefined;
    }
    const next = diagnosis ? 'planning' : 'diagnosis';
    const replace_plan_revision = state.replan_request ? state.approval.revision : state.replace_plan_revision;
    const latest = new Map(state.attempts.map(attempt => [attempt.unit_id, attempt]));
    const carryover = state.approval?.unit_digests ? {
      revision: state.approval.revision, unit_digests: state.approval.unit_digests,
      attempts: [...latest.values()].filter(attempt => attempt.status === 'passed')
    } : state.carryover;
    await this.state.commit(current, {
      phase: next, attempts: [], approval: null, diagnosis, replace_plan_revision, repair_counts: state.repair_counts,
      failure_signatures: state.failure_signatures, environment_check: state.environment_check,
      source_inventory: state.source_inventory, destination_baseline: state.destination_baseline,
      replan_count: count + 1, carryover
    }, {
      type: 'replanned', actor, reason, next, request: state.replan_request,
      ...(overrideBudget && { budget_override: true }), kept_candidates: carryover?.attempts.map(attempt => attempt.unit_id) ?? []
    });
    return { phase: next };
  }

  async start(unitId, actor) {
    const current = await this.state.current();
    const { state } = current;
    if (state.phase !== 'implementation') throw new Error('Advance to implementation before starting an attempt.');
    if (separatesRoles(state)) {
      const leads = (this.artifacts.config.engine_specialists ?? [])
        .filter(entry => entry.action === 'implement').map(entry => `gems-${entry.id}`);
      if (!['gems-engine-specialist', ...leads].includes(actor)) throw new Error('Only the destination Engine Specialist can start an implementation attempt.');
    }
    if (state.environment_block) throw new Error(environmentBlocker(state.environment_block));
    if (state.repair_block) throw new Error(state.repair_block.reason);
    if (state.replan_request) throw new Error('The Engine Specialist requested replanning. The Orchestrator must record it before more implementation.');
    if (state.attempts.some(attempt => attempt.status === 'started')) throw new Error('An attempt is open. Run gems resume.');
    const plan = await this.contracts.plan(state);
    const unit = plan.data.units.find(item => item.id === unitId);
    if (!unit) throw new Error(`Unknown plan unit: ${unitId}.`);
    const passed = passedAttempts(plan.data.units, state.attempts);
    const pending = unit.depends_on.filter(id => !passed.get(id));
    if (pending.length) throw new Error(`Unit ${unitId} is waiting for: ${pending.join(', ')}.`);
    const attempt = {
      id: randomUUID(), status: 'started', unit_id: unitId, actor,
      plan_revision: plan.data.revision, plan_digest: plan.digest,
      dependencies: Object.fromEntries(unit.depends_on.map(id => [id, passed.get(id).id])),
      before: await this.artifacts.fingerprints(unit.paths)
    };
    await this.state.commit(current, { ...state, attempts: [...state.attempts, attempt] }, {
      type: 'attempt-started', actor, attempt
    });
    return attempt;
  }

  openAttempt(state, id) {
    const attempt = state.attempts.find(item => item.id === id && item.status === 'started');
    if (!attempt) throw new Error(`No open attempt with ID ${id}. Run gems resume.`);
    return attempt;
  }

  /** Build and test checks of a unit with their commands resolved from the environment record. */
  async resolvedChecks(unit) {
    const checks = unit.technical_checks.filter(check => technicalKinds.includes(check.kind));
    if (!checks.some(check => check.uses)) return checks;
    const { data } = await readEnvironment(this.artifacts);
    return checks.map(check => (check.uses ? { ...check, command: resolveCheck(data, check) } : check));
  }

  async validationAttempt(state, id, actor) {
    if (state.phase !== 'implementation' || !separatesRoles(state)) {
      throw new Error('Managed build and test execution requires an implementation phase with an approved separated-roles plan.');
    }
    const attempt = this.openAttempt(state, id);
    if (actor !== undefined) requireActor(actor, attempt.actor);
    const plan = await this.contracts.plan(state);
    if (plan.digest !== attempt.plan_digest || attempt.unit_id !== plan.data.final_validation_unit) {
      throw new Error('Build and tests run only in the open final validation attempt for the approved plan.');
    }
    const unit = plan.data.units.find(item => item.id === attempt.unit_id);
    return { attempt, plan, unit, checks: await this.resolvedChecks(unit) };
  }

  /** The approval covers the attempt, the plan, the candidate files and, for environment checks, the exact commands. */
  async validationSnapshot(attempt, plan, checks) {
    const scope = unitScope(plan.data.units, attempt.unit_id);
    const paths = [...new Set(plan.data.units.filter(item => scope.has(item.id)).flatMap(item => item.paths))].sort();
    const inputs = await this.artifacts.fingerprints(paths);
    const commands = checks.some(check => check.uses) ? checks.map(check => [check.id, check.command]) : undefined;
    const material = commands ? [attempt.id, plan.digest, inputs, commands] : [attempt.id, plan.digest, inputs];
    const digest = createHash('sha256').update(JSON.stringify(material)).digest('hex');
    return { inputs, digest };
  }

  async reviewValidation(id) {
    const { state } = await this.state.current();
    const { attempt, plan, unit, checks } = await this.validationAttempt(state, id);
    await this.verifyContent(state, plan.data, unitScope(plan.data.units, unit.id));
    const { digest } = await this.validationSnapshot(attempt, plan, checks);
    return {
      attempt_id: id, unit_id: unit.id, implementer: attempt.actor, plan_revision: plan.data.revision, digest,
      approved: attempt.validation_approval?.digest === digest,
      checks
    };
  }

  async approveValidation(id, actor, reviewedDigest) {
    const current = await this.state.current();
    const { attempt, plan, checks } = await this.validationAttempt(current.state, id);
    const { digest } = await this.validationSnapshot(attempt, plan, checks);
    if (digest !== reviewedDigest) throw new Error('The validation inputs changed after review. Show the current attempt and request a fresh approval.');
    if (attempt.validation_approval?.digest === digest) return attempt.validation_approval;
    if (attempt.check_runs?.length) throw new Error('Validation already started. Close this attempt before approving changed inputs.');
    const approval = { attempt_id: id, plan_revision: plan.data.revision, digest, actor };
    const updated = { ...attempt, validation_approval: approval };
    await this.state.commit(current, { ...current.state, attempts: current.state.attempts.map(item => item.id === id ? updated : item) }, {
      type: 'final-validation-approved', actor, approval
    });
    return approval;
  }

  async runCheck(id, checkId, actor, retryLaunch = false) {
    const current = await this.state.current();
    const { state } = current;
    if (validatesIncrementally(state)) {
      const smoke = await this.smokeCheck(state, id, checkId);
      if (smoke) return this.runSmoke(current, smoke, actor);
    }
    const { attempt, plan, unit, checks } = await this.validationAttempt(state, id, actor);
    const check = checks.find(item => item.id === checkId);
    if (!check) throw new Error(`Unknown build or test check: ${checkId}.`);
    const runs = attempt.check_runs ?? [];
    const latest = currentRuns(attempt);
    const prior = latest.get(checkId);
    if (retryLaunch && (!launchWasDenied(prior) || runs.filter(run => run.check_id === checkId).length !== 1)) {
      throw new Error('Only one launch retry is available for a check denied before starting.');
    }
    if (!retryLaunch && launchWasDenied(prior)) {
      const usedRetry = runs.filter(run => run.check_id === checkId).length > 1;
      throw new Error(usedRetry
        ? 'The process still could not start after the launch retry. Stop and report the environment blocker.'
        : 'The process did not start. Resolve the execution permission and retry the same check with --retry-launch.');
    }
    if ([...latest.values()].some(run => run !== (retryLaunch ? prior : undefined) &&
        (run.outcome !== 'passed' || run.check_id === checkId))) {
      throw new Error('A check is running, failed, or already recorded. Review the attempt before retrying.');
    }
    if (check.kind === 'test' && checks.some(item => item.kind === 'build' &&
        latest.get(item.id)?.outcome !== 'passed')) {
      throw new Error('Finish the approved build checks before running a test.');
    }
    const { inputs, digest } = await this.validationSnapshot(attempt, plan, checks);
    if (attempt.validation_inputs && changedPaths(attempt.validation_inputs, inputs).length) {
      throw new Error('Candidate files changed during validation. Close this attempt and validate the changed candidate.');
    }
    if (attempt.validation_approval?.digest !== digest) {
      throw new Error('Build and tests require explicit approval of this attempt and candidate. Run gems attempt review-validation.');
    }
    if (!runs.length) await this.verifyContent(state, plan.data, unitScope(plan.data.units, unit.id));
    const run = { id: randomUUID(), check_id: checkId, kind: check.kind, actor, outcome: 'running' };
    const started = { ...attempt, check_runs: [...runs, run], validation_inputs: inputs };
    return this.executeRun(current, started, run, check.command, actor);
  }

  /** The playable unit's smoke check, when the plan runs it from the environment record. */
  async smokeCheck(state, id, checkId) {
    const attempt = state.attempts.find(item => item.id === id && item.status === 'started');
    if (!attempt || state.phase !== 'implementation') return null;
    const plan = await this.contracts.plan(state);
    if (attempt.unit_id !== plan.data.playable_validation_unit) return null;
    const unit = plan.data.units.find(item => item.id === attempt.unit_id);
    const check = unit.technical_checks.find(item => item.id === checkId);
    if (check?.kind !== 'playable-observation' || !check.uses) return null;
    return { attempt, check };
  }

  /**
   * Level 2 validation: a short scripted run of the first playable stage. It needs no developer approval and
   * may repeat after a correction, within the configured budget per attempt.
   */
  async runSmoke(current, { attempt, check }, actor) {
    if (separatesRoles(current.state)) requireActor(actor, attempt.actor);
    const runs = (attempt.check_runs ?? []).filter(run => run.check_id === check.id);
    if (runs.some(run => run.outcome === 'running')) throw new Error('The smoke check is already running.');
    const budget = this.artifacts.config.smoke_budget ?? defaultSmokeBudget;
    if (runs.length >= budget) {
      throw new Error(`The smoke budget (${budget} runs) is used up for this attempt. Report the latest summary to the Orchestrator.`);
    }
    const command = resolveCheck((await readEnvironment(this.artifacts)).data, check);
    // The smoke result stands for the files as they were when it ran.
    const inputs = await this.artifacts.fingerprints(Object.keys(attempt.before));
    const run = { id: randomUUID(), check_id: check.id, kind: check.kind, actor, outcome: 'running', inputs };
    return this.executeRun(current, { ...attempt, check_runs: [...(attempt.check_runs ?? []), run] }, run, command, actor);
  }

  async executeRun(current, started, run, command, actor) {
    const { state } = current;
    const id = started.id;
    await this.state.commit(current, { ...state, attempts: state.attempts.map(item => item.id === id ? started : item) }, {
      type: 'technical-check-started', actor, attempt_id: id, check: run
    });
    const result = await this.executeCheck(this.artifacts, run, command)
      .catch(error => ({ ...run, outcome: 'failed', exit_code: null, error: error.message }));
    // A blocked advance can append an event while the process is running.
    for (let retries = 0; ; retries++) {
      const latest = await this.state.current();
      const active = this.openAttempt(latest.state, id);
      const updated = { ...active, check_runs: active.check_runs.map(item => item.id === run.id ? result : item) };
      try {
        await this.state.commit(latest, { ...latest.state, attempts: latest.state.attempts.map(item => item.id === id ? updated : item) }, {
          type: 'technical-check-finished', actor, attempt_id: id, check: result
        });
        return result;
      } catch (error) {
        if (error.cause?.code !== 'EEXIST' || retries >= 2) throw error;
      }
    }
  }

  async finish(id, actor) {
    const current = await this.state.current();
    const { state } = current;
    const attempt = this.openAttempt(state, id);
    const strict = separatesRoles(state);
    if (strict) requireActor(actor, attempt.actor);
    if (attempt.check_runs?.some(run => run.outcome === 'running')) throw new Error('A technical check is still running.');
    const plan = await this.contracts.plan(state);
    if (plan.digest !== attempt.plan_digest) throw new Error('Attempt was started under a different plan. Run gems resume.');
    const report = await this.artifacts.read('implementation', `attempts/${id}.json`);
    const { data } = report;
    if (data.attempt_id !== id || data.plan_revision !== attempt.plan_revision || data.unit_id !== attempt.unit_id) {
      throw new Error('The implementation report does not match the open attempt, plan revision, and unit.');
    }
    const unit = plan.data.units.find(item => item.id === attempt.unit_id);
    const final = unit.id === plan.data.final_validation_unit;
    const playable = unit.id === plan.data.playable_validation_unit;
    const plannedChecks = new Set(unit.technical_checks.map(check => check.id));
    const results = new Map(data.technical_checks.map(check => [check.id, check]));
    if (results.size !== data.technical_checks.length || [...results.keys()].some(id => !plannedChecks.has(id))) {
      throw new Error('The implementation report contains duplicate or unplanned technical checks.');
    }
    if (data.outcome === 'passed') {
      if (!data.candidate_revision) throw new Error('A passed attempt requires a candidate revision.');
      const pending = [...plannedChecks].filter(id => results.get(id)?.outcome !== 'passed');
      if (pending.length) throw new Error(`The planned technical checks must pass: ${pending.join(', ')}.`);
      if (final && strict) {
        const missing = unit.technical_checks.filter(check => technicalKinds.includes(check.kind) &&
          !attempt.check_runs?.some(run => run.check_id === check.id && run.outcome === 'passed' && run.evidence));
        if (missing.length) throw new Error(`Run these validation checks through GEMS before passing the attempt: ${missing.map(check => check.id).join(', ')}.`);
        const inputs = await this.artifacts.fingerprints(Object.keys(attempt.validation_inputs));
        if (changedPaths(attempt.validation_inputs, inputs).length) {
          throw new Error('Candidate files changed after validation. Close this attempt and validate the changed candidate.');
        }
      } else if (final || playable) {
        const latestRuns = currentRuns(attempt);
        const missing = unit.technical_checks.filter(check => {
          if (!technicalKinds.includes(check.kind) && check.kind !== 'playable-observation') return false;
          if (check.kind === 'playable-observation' && check.uses) {
            const run = latestRuns.get(check.id);
            return !(run?.outcome === 'passed' && run.evidence);
          }
          return !results.get(check.id).evidence?.length;
        });
        if (missing.length) throw new Error(`Validation checks need evidence: ${missing.map(check => check.id).join(', ')}.`);
        for (const check of unit.technical_checks.filter(item => item.kind === 'playable-observation' && item.uses)) {
          const { inputs } = latestRuns.get(check.id);
          if (inputs && changedPaths(inputs, await this.artifacts.fingerprints(Object.keys(inputs))).length) {
            throw new Error(`Files changed after the ${check.id} smoke run. Run it again on the current files.`);
          }
        }
      }
      if (verifiesContent(state) && state.destination_baseline) {
        const content = await this.contracts.contentReport(state, plan.data);
        if (content.new_media) {
          await this.state.commit(current, state, { type: 'content-checked', actor, attempt_id: id, trigger: 'finish', ...contentSummary(content) });
          throw new Error(`New media that is not an original: ${content.new_media_paths.join(', ')}.\nUse the mapped originals (gems assets transfer) and delete the new files, or ask the developer for an approved exception.`);
        }
      }
      if (validatesIncrementally(state) && !final) {
        const quick = await this.runQuick(unit.paths);
        if (!quick.passed) {
          await this.state.commit(current, state, {
            type: 'quick-check', actor, attempt_id: id, trigger: 'finish', ...quickSummary(quick)
          });
          const lines = quick.issues.filter(issue => issue.severity === 'error').slice(0, 5)
            .map(issue => `${issue.file ?? issue.source}${issue.line ? `:${issue.line}` : ''}: ${issue.message}`);
          throw new Error(`Quick checks failed for ${unit.id}:\n${lines.join('\n')}\nFix them in this attempt; run gems check quick for the full list.`);
        }
      }
      await this.verifyContent(state, plan.data, final || playable ? unitScope(plan.data.units, unit.id) : new Set([unit.id]));
    }
    const runs = [...currentRuns(attempt).values()];
    const permissionDenied = runs.some(launchWasDenied);
    const failedRun = runs.find(run => run.outcome === 'failed');
    const environmentRun = separatesEnvironment(state) && data.outcome === 'failed'
      ? runs.find(run => run.failure_class === 'environment' || launchWasDenied(run)) : undefined;
    if (strict && (final || playable) && data.outcome === 'failed' && !data.failure && !permissionDenied && !environmentRun) {
      throw new Error('Record whether the validation failure needs an autofix or replanning, and why.');
    }
    const runEvidence = (attempt.check_runs ?? []).flatMap(run => run.evidence ? [run.evidence] : []);
    const evidence = await this.artifacts.evidence([...new Set([
      ...data.technical_checks.flatMap(check => check.evidence ?? []), ...runEvidence.map(file => file.path)
    ])]);
    for (const stored of runEvidence) {
      if (evidence.find(file => file.path === stored.path)?.digest !== stored.digest) {
        throw new Error(`Technical check log changed: ${stored.path}.`);
      }
    }
    // The CLI, not the report, decides that an environment failure goes to the environment route.
    let failure = strict && data.outcome === 'failed' && data.failure ? data.failure : undefined;
    if (environmentRun) {
      failure = {
        action: 'environment', reason: environmentRun.summary?.[0] ?? environmentRun.error ?? 'The check could not run in this environment.',
        check_id: environmentRun.check_id, signature: environmentRun.signature ?? null,
        ...(data.failure && { reported: data.failure })
      };
    }
    const finished = {
      ...attempt, status: data.outcome, candidate_revision: data.candidate_revision,
      files: await this.artifacts.fingerprints(Object.keys(attempt.before)),
      result: { path: report.name, digest: report.digest }, evidence,
      ...(failure ? { failure } : {})
    };
    let repair = {};
    let environmentBlock;
    if (environmentRun) {
      environmentBlock = {
        attempt_id: id, unit_id: attempt.unit_id, check_id: environmentRun.check_id, signature: failure.signature,
        reason: failure.reason, summary: environmentRun.summary ?? [], sequence: current.sequence + 1
      };
    } else {
      const signature = separatesEnvironment(state) && data.outcome === 'failed'
        ? failedRun?.signature ?? reasonSignature(data.failure?.reason) : undefined;
      repair = repairStateAfter(state, finished, signature);
    }
    const request = !permissionDenied && !environmentRun && finished.failure?.action === 'replan'
      ? { attempt_id: id, actor, reason: finished.failure.reason } : undefined;
    await this.state.commit(current, {
      ...state, ...repair, ...(environmentBlock && { environment_block: environmentBlock }),
      replan_request: request, attempts: state.attempts.map(item => item.id === id ? finished : item)
    }, {
      type: 'attempt-finished', actor, attempt: finished, replan_request: request, repair_block: repair.repair_block,
      ...(environmentBlock && { environment_block: environmentBlock })
    });
    if (environmentBlock) return { ...finished, environment_block: environmentBlock };
    return repair.repair_block ? { ...finished, repair_block: repair.repair_block } : finished;
  }

  async submitVerification(actor) {
    const current = await this.state.current();
    const { state } = current;
    if (state.phase !== 'verification') throw new Error('The current candidate must be handed off to verification first.');
    requireActor(actor, verifier);
    const { candidate, report } = await this.contracts.verificationReport(state);
    const submission = { actor, path: report.name, digest: report.digest, ...candidate };
    if (state.verification_submission?.digest === submission.digest) return state.verification_submission;
    await this.state.commit(current, { ...state, verification_submission: submission }, {
      type: 'verification-submitted', actor, submission
    });
    return submission;
  }

  async resume() {
    const { state } = await this.state.current();
    const attempt = state.attempts.find(item => item.status === 'started');
    let changed = [];
    let fileReviewError;
    if (attempt) {
      try {
        changed = changedPaths(attempt.before, await this.artifacts.fingerprints(Object.keys(attempt.before)));
      } catch (error) {
        fileReviewError = error.message;
      }
    }
    return {
      phase: state.phase,
      approval: state.approval,
      attempt: attempt ?? null,
      repair_block: state.repair_block,
      environment_block: state.environment_block,
      changed_paths: changed,
      file_review_error: fileReviewError,
      contract: await this.contracts.check(state)
    };
  }

  async abandon(id, reason, reconciled, actor) {
    const current = await this.state.current();
    const { state } = current;
    const attempt = this.openAttempt(state, id);
    if (separatesRoles(state)) requireActor(actor, coordinator);
    if (attempt.check_runs?.some(run => run.outcome === 'running') && !reconciled) {
      throw new Error('Confirm the technical process has stopped before abandoning this attempt with --reconciled.');
    }
    const files = await this.artifacts.fingerprints(Object.keys(attempt.before));
    const changed = changedPaths(attempt.before, files);
    if (changed.length && !reconciled) {
      throw new Error(`Review partial files before abandoning: ${changed.join(', ')}. Confirm with --reconciled.`);
    }
    const abandoned = { ...attempt, status: 'abandoned', files, reason };
    const repair = repairStateAfter(state, abandoned);
    await this.state.commit(current, {
      ...state, ...repair, attempts: state.attempts.map(item => item.id === id ? abandoned : item)
    }, {
      type: 'attempt-abandoned', actor, attempt: abandoned, changed_paths: changed, repair_block: repair.repair_block
    });
    return repair.repair_block ? { ...abandoned, repair_block: repair.repair_block } : abandoned;
  }

  async allowRetry(reason, actor) {
    const current = await this.state.current();
    const { state } = current;
    if (separatesRoles(state)) requireActor(actor, coordinator);
    if (!state.repair_block) throw new Error('No repair block is active. Run gems resume.');
    if (!reason.trim()) throw new Error('Record the reason for resuming after the repair block.');
    const { unit_id } = state.repair_block;
    await this.state.commit(current, {
      ...state, repair_block: undefined, repair_counts: { ...state.repair_counts, [unit_id]: 0 }
    }, {
      type: 'repair-retry-authorized', actor, reason, unit_id
    });
    return { unit_id, reason };
  }
}
