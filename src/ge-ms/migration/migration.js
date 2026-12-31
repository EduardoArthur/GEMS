import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contentReportFile, contentSummary, inventoryFile, scanSource, transferContent } from '../content/content.js';
import { coverageReportFile, coverageSummary } from '../content/coverage.js';
import { engineAdapter, engineAdapters } from '../engine-adapters.js';
import { languages } from '../content/languages.js';
import { sha256 } from '../shared/project-files.js';
import { sourceDescriptionFile } from '../content/source-description.js';
import { checkEnvironment, resolveCheck } from '../checks/environment.js';
import { reasonSignature } from '../checks/failure-classes.js';
import { runQuickChecks } from '../checks/quick-checks.js';
import { MigrationArtifacts } from './migration-artifacts.js';
import { MigrationContracts, changedPaths, handoffs, passedAttempts, unitDigests, unitScope } from './migration-contracts.js';
import { MigrationState } from './migration-state.js';
import { nextAction } from './next-action.js';
import { executeTechnicalCheck, technicalKinds } from '../checks/technical-checks.js';

const coordinator = 'ge-ms-orchestrator';
const verifier = 'ge-ms-equivalence-verifier';
const maxFailedAttempts = 3;

function requireActor(actor, expected) {
  if (actor !== expected) throw new Error(`This action belongs to ${expected}.`);
}

function currentRuns(attempt) {
  return new Map(attempt.check_runs?.map(run => [run.check_id, run]));
}

function quickSummary(result) {
  return {
    passed: result.passed, errors: result.errors, warnings: result.warnings,
    commands_run: result.commands_run, commands_cached: result.commands_cached,
    rules: [...new Set(result.issues.map(issue => issue.rule).filter(Boolean))]
  };
}

const openAttempt = state => state.attempts.find(attempt => attempt.status === 'started');

const withAttempt = (state, updated) => state.attempts.map(attempt => (attempt.id === updated.id ? updated : attempt));

function environmentBlocker(block) {
  return `Environment failure in ${block.check_id ?? block.unit_id}: ${block.reason} Fix the machine or migration-environment.json, then run ge-ms env check. Replanning does not change the environment.`;
}

const seenSignature = (state, unitId, signature) => state.failure_signatures?.[unitId]?.[signature] ?? 0;

const withSignature = (state, unitId, signature) => ({
  ...state.failure_signatures,
  [unitId]: { ...state.failure_signatures?.[unitId], [signature]: seenSignature(state, unitId, signature) + 1 }
});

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
  const count = (Object.hasOwn(counts, id) ? counts[id] : 0) + 1;
  let reason;
  if (signature && seenSignature(state, id, signature)) {
    reason = `The same failure repeated in ${id} after a correction (signature ${signature}). Review the cause with the developer before another attempt.`;
  } else if (count >= maxFailedAttempts) {
    reason = `Stopped after ${count} unsuccessful attempts for ${id}. Review the cause before another correction.`;
  }
  return {
    repair_counts: { ...counts, [id]: count },
    ...(signature && { failure_signatures: withSignature(state, id, signature) }),
    ...(reason && { repair_block: { unit_id: id, attempt_id: attempt.id, reason } })
  };
}

/**
 * Keep the passed attempts of units whose definition did not change in the new plan, provided their
 * dependencies are kept too. Everything else is implemented again. The attempts stay in the order they ran:
 * the last one is the candidate, and the last to touch a shared file defines its content.
 */
function carryAttempts(carryover, plan, digests) {
  if (!carryover) return [];
  const previous = new Map(carryover.attempts.map(attempt => [attempt.unit_id, attempt]));
  const units = new Map(plan.data.units.map(unit => [unit.id, unit]));
  const carried = new Map();
  const visit = id => {
    if (carried.has(id)) return carried.get(id);
    carried.set(id, null);
    const unit = units.get(id);
    const attempt = previous.get(id);
    const keep = unit && attempt && carryover.unit_digests[id] === digests[id] &&
      unit.depends_on.every(dependency => attempt.dependencies[dependency] === visit(dependency)?.id);
    const value = keep ? {
      ...attempt, plan_revision: plan.data.revision, plan_digest: plan.digest,
      carried_from: { revision: carryover.revision, plan_digest: attempt.plan_digest }
    } : null;
    carried.set(id, value);
    return value;
  };
  return carryover.attempts.map(attempt => visit(attempt.unit_id)).filter(Boolean);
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

  /** Append an event that leaves the migration state as it is. */
  async record(event) {
    const latest = await this.state.current();
    await this.state.commit(latest, latest.state, event);
  }

  /** Write a report to the output folder, where criteria can cite it as evidence; returns its digest. */
  async writeReport(name, report) {
    const content = `${JSON.stringify(report, null, 2)}\n`;
    await writeFile(join(this.artifacts.outputRoot, name), content);
    return sha256(content);
  }

  async status(summary = false) {
    const { state, sequence } = await this.state.current();
    const contract = await this.contracts.check(state);
    if (!summary) return { ...state, sequence, contract };
    const { phase, approval, candidate, attempts, replan_request, repair_block, environment_block, environment_check } = state;
    return {
      phase, sequence, plan_revision: approval?.revision ?? null, candidate, replan_request, repair_block, environment_block,
      replan_count: state.replan_count ?? 0,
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
    return {
      phase: report.phase,
      next: report.next,
      sequence,
      passed: report.passed,
      blockers: report.blockers,
      recipient: handoff?.recipient,
      artifacts: [...new Set([...(handoff?.artifacts ?? []), ...(attempt?.evidence ?? []).map(file => file.path)])],
      checks: handoff?.checks ?? 'Integrity of the recorded delivery and evidence.'
    };
  }

  async advance(actor, expectedPhase) {
    const current = await this.state.current();
    if (current.state.approval) requireActor(actor, coordinator);
    if (expectedPhase && current.state.phase !== expectedPhase) {
      throw new Error(`Expected the ${expectedPhase} phase, but the current phase is ${current.state.phase}. Run ge-ms status.`);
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

  async scanSource(actor) {
    const setup = await this.artifacts.read('setup');
    const sourceRoot = await this.artifacts.verifySource(setup.data);
    const { adapter, description } = await this.contracts.requireSourceAdapter(setup.data.source_engine);
    const inventory = await scanSource(sourceRoot, setup.data.source_engine, adapter);
    const digest = await this.writeReport(inventoryFile, inventory);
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

  async transferAssets(actor) {
    const { state } = await this.state.current();
    const open = openAttempt(state);
    if (!open) throw new Error('Open the attempt of the unit that owns the content first.');
    requireActor(actor, open.actor);
    const plan = await this.contracts.plan(state);
    const { authored } = await this.contracts.authoredContent(state);
    const setup = await this.artifacts.read('setup');
    const sourceRoot = await this.artifacts.verifySource(setup.data);
    const mappings = plan.data.content_mappings.filter(mapping => mapping.unit_id === open.unit_id && mapping.mode !== 'exception' && mapping.target);
    const result = await transferContent({
      artifacts: this.artifacts, engineId: this.artifacts.config.target_engine, sourceRoot, mappings,
      originals: new Map(authored.map(item => [item.id, item]))
    });
    await this.record({ type: 'assets-transferred', actor, attempt_id: open.id, counts: result.counts });
    return result;
  }

  /** Register new resources in the destination's project records, for engines that keep a registry (GameMaker). */
  async registerProject(actor) {
    const adapter = engineAdapter(this.artifacts.config.target_engine);
    if (!adapter.register) {
      return { registered_resources: [], registered_events: [], note: 'This destination engine discovers resources from the file system; nothing to register.' };
    }
    const result = await adapter.register(this.artifacts.projectRoot);
    await this.record({ type: 'project-registered', actor, resources: result.registered_resources.length, events: result.registered_events.length });
    return result;
  }

  async coverageCheck(actor) {
    const { state } = await this.state.current();
    const report = await this.contracts.coverageReport(state);
    await this.writeReport(coverageReportFile, report);
    await this.record({ type: 'coverage-checked', actor, ...coverageSummary(report) });
    return { ...report, report: coverageReportFile };
  }

  async contentCheck(actor) {
    const { state } = await this.state.current();
    const plan = await this.contracts.plan(state, state.phase !== 'planning');
    const report = await this.contracts.contentReport(state, plan.data);
    await this.writeReport(contentReportFile, report);
    await this.record({ type: 'content-checked', actor, trigger: 'command', ...contentSummary(report) });
    return { ...report, report: contentReportFile, passed: !report.new_media && !report.unbound && !report.missing };
  }

  async next() {
    const { state } = await this.state.current();
    const contract = await this.contracts.check(state);
    const exists = name => this.artifacts.outputFile(name).then(() => true, () => false);
    const read = kind => this.artifacts.read(kind).catch(() => null);
    const facts = {
      state, contract,
      setupExists: await exists('migration-setup.json'),
      diagnosisExists: await exists('migration-diagnosis.json'),
      lead: `ge-ms-${this.artifacts.config.engine_specialists.find(entry => entry.action === 'implement').id}`,
      plan: null
    };
    const setup = await read('setup');
    if (state.phase === 'diagnosis') {
      const environment = await read('environment');
      facts.environmentPassed = Boolean(environment && state.environment_check?.passed && state.environment_check.digest === environment.digest);
      // A source engine without an adapter is described first; a route without a recipe is mapped with the plan.
      if (setup && !engineAdapters.some(adapter => adapter.id === setup.data.source_engine)) {
        facts.sourceDescription = { recorded: await exists(sourceDescriptionFile), engine: setup.data.source_engine, languages: languages.map(language => language.id) };
      }
    }
    if (state.phase === 'planning' && setup) facts.needsRouteMapping = !(await this.contracts.routeRecipe(setup.data.source_engine));
    if (state.phase === 'planning' || state.phase === 'implementation') {
      try {
        facts.plan = { data: (await this.contracts.plan(state, state.phase === 'implementation')).data };
      } catch (error) {
        facts.plan = { error: error.message.split('\n')[0] };
      }
    }
    return nextAction(facts);
  }

  /** The environment record is optional here: without it, only the static checks run. */
  async runQuick(files) {
    const environment = await this.artifacts.read('environment').then(({ data }) => data, () => null);
    return runQuickChecks({
      artifacts: this.artifacts, engineId: this.artifacts.config.target_engine, files, environment, execute: this.executeCheck
    });
  }

  /**
   * Level 0 validation: static project checks plus the environment record's quick commands, over the open
   * attempt's paths or the given files. Records the outcome without changing the migration state.
   */
  async quickCheck(actor, files = []) {
    const { state } = await this.state.current();
    const open = openAttempt(state);
    let targets = files;
    if (!targets.length) {
      if (!open) throw new Error('Open an attempt or name the files to check.');
      const plan = await this.contracts.plan(state);
      targets = plan.data.units.find(unit => unit.id === open.unit_id).paths;
    }
    for (const file of targets) this.artifacts.destinationPath(file);
    const result = await this.runQuick(targets);
    await this.record({ type: 'quick-check', actor, attempt_id: open?.id ?? null, trigger: 'command', ...quickSummary(result) });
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
    if (reviewedDigest !== plan.digest) {
      throw new Error('The plan changed after it was displayed. Run ge-ms plan review and obtain a fresh approval.');
    }
    if (revision === current.state.replace_plan_revision) throw new Error('Use a new revision to address the replan request.');
    const exceptions = plan.data.content_mappings.some(item => item.mode === 'exception');
    if (exceptions && !acceptContentExceptions) {
      throw new Error('Review the authored content exceptions and explicitly approve them with --accept-content-exceptions.');
    }
    const approval = { revision, digest: plan.digest, actor, ...(exceptions && { content_exceptions_accepted: true }) };
    const { authored } = await this.contracts.authoredContent(current.state);
    const unit_digests = unitDigests(plan.data, authored, (await this.contracts.inventory(current.state)).data);
    const attempts = carryAttempts(current.state.carryover, plan, unit_digests);
    const carried_units = attempts.map(attempt => attempt.unit_id);
    await this.state.commit(current, { ...current.state, approval: { ...approval, unit_digests }, attempts, replace_plan_revision: undefined, failed_criteria: undefined }, {
      type: 'plan-approved', actor, approval: { ...approval, unit_digests }, carried_units
    });
    return current.state.carryover ? { ...approval, carried_units } : approval;
  }

  async replan(reason, actor, overrideBudget = false) {
    const current = await this.state.current();
    const { state } = current;
    if (state.phase === 'diagnosis') throw new Error('Diagnosis is already the current phase.');
    if (state.approval) requireActor(actor, coordinator);
    if (state.environment_block) throw new Error(environmentBlocker(state.environment_block));
    if (state.repair_block) throw new Error(state.repair_block.reason);
    if (openAttempt(state)) throw new Error('Resolve the open attempt before replanning. Run ge-ms resume.');
    const budget = this.artifacts.config.max_replans;
    const count = state.replan_count ?? 0;
    if (Number.isInteger(budget) && count >= budget && !overrideBudget) {
      throw new Error(`The replanning budget (${budget}) is used up. Show the developer the previous replans with ge-ms history and record their explicit decision with --override-budget.`);
    }
    // Changed or missing inputs require a new diagnosis before a new plan can be approved.
    const diagnosis = await this.contracts.diagnosis(state).catch(() => undefined);
    const next = diagnosis ? 'planning' : 'diagnosis';
    const replace_plan_revision = state.replan_request ? state.approval.revision : state.replace_plan_revision;
    const latest = new Map(state.attempts.map(attempt => [attempt.unit_id, attempt]));
    const carryover = state.approval ? {
      revision: state.approval.revision, unit_digests: state.approval.unit_digests,
      attempts: state.attempts.filter(attempt => attempt.status === 'passed' && latest.get(attempt.unit_id) === attempt)
    } : state.carryover;
    await this.state.commit(current, {
      phase: next, attempts: [], approval: null, diagnosis, replace_plan_revision,
      failed_criteria: state.replan_request?.criteria ?? state.failed_criteria, repair_counts: state.repair_counts,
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
    const leads = this.artifacts.config.engine_specialists.filter(entry => entry.action === 'implement').map(entry => `ge-ms-${entry.id}`);
    if (!['ge-ms-engine-specialist', ...leads].includes(actor)) throw new Error('Only the destination Engine Specialist can start an implementation attempt.');
    if (state.environment_block) throw new Error(environmentBlocker(state.environment_block));
    if (state.repair_block) throw new Error(state.repair_block.reason);
    if (state.replan_request) throw new Error('The Engine Specialist requested replanning. The Orchestrator must record it before more implementation.');
    if (openAttempt(state)) throw new Error('An attempt is open. Run ge-ms resume.');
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

  requireOpenAttempt(state, id) {
    const attempt = openAttempt(state);
    if (attempt?.id !== id) throw new Error(`No open attempt with ID ${id}. Run ge-ms resume.`);
    return attempt;
  }

  async resolvedChecks(unit) {
    const { data } = await this.artifacts.read('environment');
    return unit.technical_checks.filter(check => technicalKinds.includes(check.kind)).map(check => ({ ...check, command: resolveCheck(data, check) }));
  }

  async validationAttempt(state, id, actor) {
    if (state.phase !== 'implementation') throw new Error('Build and tests run only in the implementation phase.');
    const attempt = this.requireOpenAttempt(state, id);
    if (actor !== undefined) requireActor(actor, attempt.actor);
    const plan = await this.contracts.plan(state);
    if (plan.digest !== attempt.plan_digest || attempt.unit_id !== plan.data.final_validation_unit) {
      throw new Error('Build and tests run only in the open final validation attempt for the approved plan.');
    }
    const unit = plan.data.units.find(item => item.id === attempt.unit_id);
    return { attempt, plan, unit, checks: await this.resolvedChecks(unit) };
  }

  /** The approval covers the attempt, the plan, the candidate files and the exact commands. */
  async validationSnapshot(attempt, plan, checks) {
    const scope = unitScope(plan.data.units, attempt.unit_id);
    const paths = [...new Set(plan.data.units.filter(item => scope.has(item.id)).flatMap(item => item.paths))].sort();
    const inputs = await this.artifacts.fingerprints(paths);
    const commands = checks.map(check => [check.id, check.command]);
    return { inputs, digest: sha256(JSON.stringify([attempt.id, plan.digest, inputs, commands])) };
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
    await this.state.commit(current, { ...current.state, attempts: withAttempt(current.state, { ...attempt, validation_approval: approval }) }, {
      type: 'final-validation-approved', actor, approval
    });
    return approval;
  }

  async runCheck(id, checkId, actor) {
    const current = await this.state.current();
    const { state } = current;
    const smoke = await this.smokeCheck(state, id, checkId);
    if (smoke) return this.runSmoke(current, smoke, actor);
    const { attempt, plan, unit, checks } = await this.validationAttempt(state, id, actor);
    const check = checks.find(item => item.id === checkId);
    if (!check) throw new Error(`Unknown build or test check: ${checkId}.`);
    const runs = attempt.check_runs ?? [];
    if (runs.some(run => run.outcome !== 'passed' || run.check_id === checkId)) {
      throw new Error('A check is running, failed, or already recorded. Review the attempt before retrying.');
    }
    if (check.kind === 'test' && !runs.length) throw new Error('Finish the approved build checks before running a test.');
    const { inputs, digest } = await this.validationSnapshot(attempt, plan, checks);
    if (attempt.validation_inputs && changedPaths(attempt.validation_inputs, inputs).length) {
      throw new Error('Candidate files changed during validation. Close this attempt and validate the changed candidate.');
    }
    if (attempt.validation_approval?.digest !== digest) {
      throw new Error('Build and tests require explicit approval of this attempt and candidate. Run ge-ms attempt review-validation.');
    }
    if (!runs.length) await this.verifyContent(state, plan.data, unitScope(plan.data.units, unit.id));
    const run = { id: randomUUID(), check_id: checkId, kind: check.kind, actor, outcome: 'running' };
    const started = { ...attempt, check_runs: [...runs, run], validation_inputs: inputs };
    return this.executeRun(current, started, run, check.command, actor);
  }

  /** The playable unit's smoke check, when the plan runs it from the environment record. */
  async smokeCheck(state, id, checkId) {
    const attempt = openAttempt(state);
    if (attempt?.id !== id || state.phase !== 'implementation') return null;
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
    requireActor(actor, attempt.actor);
    const runs = (attempt.check_runs ?? []).filter(run => run.check_id === check.id);
    if (runs.some(run => run.outcome === 'running')) throw new Error('The smoke check is already running.');
    const budget = this.artifacts.config.smoke_budget;
    if (runs.length >= budget) {
      throw new Error(`The smoke budget (${budget} runs) is used up for this attempt. Report the latest summary to the Orchestrator.`);
    }
    const command = resolveCheck((await this.artifacts.read('environment')).data, check);
    // The smoke result stands for the files as they were when it ran.
    const inputs = await this.artifacts.fingerprints(Object.keys(attempt.before));
    const run = { id: randomUUID(), check_id: check.id, kind: check.kind, actor, outcome: 'running', inputs };
    return this.executeRun(current, { ...attempt, check_runs: [...(attempt.check_runs ?? []), run] }, run, command, actor);
  }

  async executeRun(current, started, run, command, actor) {
    const { id } = started;
    await this.state.commit(current, { ...current.state, attempts: withAttempt(current.state, started) }, {
      type: 'technical-check-started', actor, attempt_id: id, check: run
    });
    const result = await this.executeCheck(this.artifacts, run, command)
      .catch(error => ({ ...run, outcome: 'failed', exit_code: null, error: error.message }));
    // A blocked advance can append an event while the process is running.
    for (let retries = 0; ; retries++) {
      const latest = await this.state.current();
      const active = this.requireOpenAttempt(latest.state, id);
      const updated = { ...active, check_runs: active.check_runs.map(item => item.id === run.id ? result : item) };
      try {
        await this.state.commit(latest, { ...latest.state, attempts: withAttempt(latest.state, updated) }, {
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
    const attempt = this.requireOpenAttempt(state, id);
    requireActor(actor, attempt.actor);
    if (attempt.check_runs?.some(run => run.outcome === 'running')) throw new Error('A technical check is still running.');
    const plan = await this.contracts.plan(state);
    if (plan.digest !== attempt.plan_digest) throw new Error('Attempt was started under a different plan. Run ge-ms resume.');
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
      if (final) {
        const missing = unit.technical_checks.filter(check => technicalKinds.includes(check.kind) &&
          !attempt.check_runs?.some(run => run.check_id === check.id && run.outcome === 'passed' && run.evidence));
        if (missing.length) throw new Error(`Run these validation checks through GE-MS before passing the attempt: ${missing.map(check => check.id).join(', ')}.`);
        const inputs = await this.artifacts.fingerprints(Object.keys(attempt.validation_inputs));
        if (changedPaths(attempt.validation_inputs, inputs).length) {
          throw new Error('Candidate files changed after validation. Close this attempt and validate the changed candidate.');
        }
      } else if (playable) {
        const check = unit.technical_checks.find(item => item.kind === 'playable-observation');
        const run = currentRuns(attempt).get(check.id);
        const observed = check.uses ? run?.outcome === 'passed' && run.evidence : results.get(check.id).evidence?.length;
        if (!observed) throw new Error(`Validation checks need evidence: ${check.id}.`);
        if (run && changedPaths(run.inputs, await this.artifacts.fingerprints(Object.keys(run.inputs))).length) {
          throw new Error(`Files changed after the ${check.id} smoke run. Run it again on the current files.`);
        }
      }
      const content = await this.contracts.contentReport(state, plan.data);
      if (content.new_media) {
        await this.state.commit(current, state, { type: 'content-checked', actor, attempt_id: id, trigger: 'finish', ...contentSummary(content) });
        throw new Error(`New media that is not an original: ${content.new_media_paths.join(', ')}.\nUse the mapped originals (ge-ms assets transfer) and delete the new files, or ask the developer for an approved exception.`);
      }
      if (!final) {
        const quick = await this.runQuick(unit.paths);
        if (!quick.passed) {
          await this.state.commit(current, state, {
            type: 'quick-check', actor, attempt_id: id, trigger: 'finish', ...quickSummary(quick)
          });
          const lines = quick.issues.filter(issue => issue.severity === 'error').slice(0, 5)
            .map(issue => `${issue.file ?? issue.source}${issue.line ? `:${issue.line}` : ''}: ${issue.message}`);
          throw new Error(`Quick checks failed for ${unit.id}:\n${lines.join('\n')}\nFix them in this attempt; run ge-ms check quick for the full list.`);
        }
      }
      await this.verifyContent(state, plan.data, final || playable ? unitScope(plan.data.units, unit.id) : new Set([unit.id]));
    }
    const runs = [...currentRuns(attempt).values()];
    const failedRun = runs.find(run => run.outcome === 'failed');
    // The same environment failure after a passing ge-ms env check is one the check cannot see: it counts against the unit.
    const environmentRun = data.outcome === 'failed'
      ? runs.find(run => run.failure_class === 'environment' && !seenSignature(state, unit.id, run.signature)) : undefined;
    if ((final || playable) && data.outcome === 'failed' && !data.failure && !environmentRun) {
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
    let failure = data.outcome === 'failed' ? data.failure : undefined;
    if (environmentRun) {
      failure = {
        action: 'environment', reason: environmentRun.summary[0], check_id: environmentRun.check_id, signature: environmentRun.signature,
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
        reason: failure.reason, summary: environmentRun.summary, sequence: current.sequence + 1
      };
      repair = { failure_signatures: withSignature(state, unit.id, environmentRun.signature) };
    } else {
      const signature = data.outcome === 'failed' ? failedRun?.signature ?? reasonSignature(data.failure?.reason) : undefined;
      repair = repairStateAfter(state, finished, signature);
    }
    const request = !environmentRun && finished.failure?.action === 'replan'
      ? { attempt_id: id, actor, reason: finished.failure.reason } : undefined;
    await this.state.commit(current, {
      ...state, ...repair, ...(environmentBlock && { environment_block: environmentBlock }),
      replan_request: request, attempts: withAttempt(state, finished)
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
    const { plan, candidate, report } = await this.contracts.verificationReport(state);
    const submission = { actor, path: report.name, digest: report.digest, ...candidate };
    if (state.verification_submission?.digest === submission.digest) return state.verification_submission;
    // A failed mandatory criterion needs a new plan. An inconclusive one stays with the Verifier, who can still find the evidence.
    const results = new Map(report.data.results.map(result => [result.criterion_id, result]));
    const criteria = plan.data.criteria.filter(({ id, required }) => required && results.get(id)?.outcome === 'failed');
    const request = criteria.length
      ? { actor, reason: criteria.map(({ id }) => `${id}: ${results.get(id).notes}`).join('\n'), criteria } : undefined;
    await this.state.commit(current, { ...state, verification_submission: submission, replan_request: request }, {
      type: 'verification-submitted', actor, submission, replan_request: request
    });
    return submission;
  }

  async resume() {
    const { state } = await this.state.current();
    const attempt = openAttempt(state);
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
    const attempt = this.requireOpenAttempt(state, id);
    requireActor(actor, coordinator);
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
      ...state, ...repair, attempts: withAttempt(state, abandoned)
    }, {
      type: 'attempt-abandoned', actor, attempt: abandoned, changed_paths: changed, repair_block: repair.repair_block
    });
    return repair.repair_block ? { ...abandoned, repair_block: repair.repair_block } : abandoned;
  }

  async allowRetry(reason, actor) {
    const current = await this.state.current();
    const { state } = current;
    requireActor(actor, coordinator);
    if (!state.repair_block) throw new Error('No repair block is active. Run ge-ms resume.');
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
