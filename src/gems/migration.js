import { createHash, randomUUID } from 'node:crypto';
import { MigrationArtifacts } from './migration-artifacts.js';
import { MigrationContracts, changedPaths, handoffs, passedAttempts, unitScope } from './migration-contracts.js';
import { MigrationState } from './migration-state.js';
import { executeTechnicalCheck, launchPermissionFailure, separatedExecution, technicalKinds } from './technical-checks.js';

const coordinator = 'gems-orchestrator';
const verifier = 'gems-equivalence-verifier';
const separatesRoles = state => state.approval?.execution_policy === separatedExecution;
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

function repairStateAfter(state, attempt) {
  const counts = state.repair_counts ?? {};
  const id = attempt.unit_id;
  if (attempt.status === 'passed') {
    return Object.hasOwn(counts, id) ? { repair_counts: { ...counts, [id]: 0 } } : {};
  }
  const previous = state.attempts.filter(item => item.unit_id === id && item.status !== 'started');
  const recent = previous.slice(previous.findLastIndex(item => item.status === 'passed') + 1);
  const count = (Object.hasOwn(counts, id) ? counts[id] : recent.length) + 1;
  const denied = [...currentRuns(attempt).values()].find(launchWasDenied);
  let reason;
  if (denied) {
    reason = `Launch of ${denied.check_id} was denied (${denied.error_code ?? denied.error}). Resolve the execution environment before continuing.`;
  } else if (count >= maxFailedAttempts) {
    reason = `Stopped after ${count} unsuccessful attempts for ${id}. Review the cause before another correction.`;
  }
  return {
    repair_counts: { ...counts, [id]: count },
    ...(reason && { repair_block: { unit_id: id, attempt_id: attempt.id, reason } })
  };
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
    const { phase, approval, candidate, attempts, replan_request, repair_block } = state;
    const open = attempts.find(attempt => attempt.status === 'started');
    const launch_block = open && [...currentRuns(open).values()].find(launchWasDenied);
    return {
      phase, sequence, plan_revision: approval?.revision ?? null, candidate, replan_request, repair_block, launch_block,
      attempts: attempts.map(({ id, unit_id, status }) => ({ id, unit_id, status })),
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
    const policy = this.artifacts.config.execution_policy;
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
    await this.state.commit(current, { ...current.state, approval, replace_plan_revision: undefined }, { type: 'plan-approved', actor, approval });
    return approval;
  }

  async replan(reason, actor) {
    const current = await this.state.current();
    const { state } = current;
    if (state.phase === 'diagnosis') throw new Error('Diagnosis is already the current phase.');
    if (separatesRoles(state)) requireActor(actor, coordinator);
    if (state.repair_block) throw new Error(state.repair_block.reason);
    if (state.attempts.some(attempt => attempt.status === 'started')) {
      throw new Error('Resolve the open attempt before replanning. Run gems resume.');
    }
    let diagnosis;
    try {
      diagnosis = await this.contracts.diagnosis(state);
      if (this.artifacts.config.execution_policy === separatedExecution) {
        const { data } = await this.artifacts.read('diagnosis');
        if (!data.authored_content) diagnosis = undefined;
      }
    } catch {
      // Changed or missing inputs require a new diagnosis before a new plan can be approved.
    }
    const next = diagnosis ? 'planning' : 'diagnosis';
    const replace_plan_revision = state.replan_request ? state.approval.revision : state.replace_plan_revision;
    await this.state.commit(current, {
      phase: next, attempts: [], approval: null, diagnosis, replace_plan_revision, repair_counts: state.repair_counts
    }, {
      type: 'replanned', actor, reason, next, request: state.replan_request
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
    return { attempt, plan, unit };
  }

  async validationSnapshot(attempt, plan) {
    const scope = unitScope(plan.data.units, attempt.unit_id);
    const paths = [...new Set(plan.data.units.filter(item => scope.has(item.id)).flatMap(item => item.paths))].sort();
    const inputs = await this.artifacts.fingerprints(paths);
    const digest = createHash('sha256').update(JSON.stringify([attempt.id, plan.digest, inputs])).digest('hex');
    return { inputs, digest };
  }

  async reviewValidation(id) {
    const { state } = await this.state.current();
    const { attempt, plan, unit } = await this.validationAttempt(state, id);
    await this.artifacts.verifyContent(plan.data, unitScope(plan.data.units, unit.id));
    const { digest } = await this.validationSnapshot(attempt, plan);
    return {
      attempt_id: id, unit_id: unit.id, implementer: attempt.actor, plan_revision: plan.data.revision, digest,
      approved: attempt.validation_approval?.digest === digest,
      checks: unit.technical_checks.filter(check => technicalKinds.includes(check.kind))
    };
  }

  async approveValidation(id, actor, reviewedDigest) {
    const current = await this.state.current();
    const { attempt, plan } = await this.validationAttempt(current.state, id);
    const { digest } = await this.validationSnapshot(attempt, plan);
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
    const { attempt, plan, unit } = await this.validationAttempt(state, id, actor);
    const check = unit.technical_checks.find(item => item.id === checkId);
    if (!technicalKinds.includes(check?.kind)) throw new Error(`Unknown build or test check: ${checkId}.`);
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
    if (check.kind === 'test' && unit.technical_checks.some(item => item.kind === 'build' &&
        latest.get(item.id)?.outcome !== 'passed')) {
      throw new Error('Finish the approved build checks before running a test.');
    }
    const { inputs, digest } = await this.validationSnapshot(attempt, plan);
    if (attempt.validation_inputs && changedPaths(attempt.validation_inputs, inputs).length) {
      throw new Error('Candidate files changed during validation. Close this attempt and validate the changed candidate.');
    }
    if (attempt.validation_approval?.digest !== digest) {
      throw new Error('Build and tests require explicit approval of this attempt and candidate. Run gems attempt review-validation.');
    }
    if (!runs.length) await this.artifacts.verifyContent(plan.data, unitScope(plan.data.units, unit.id));
    const run = { id: randomUUID(), check_id: checkId, actor, outcome: 'running' };
    const started = { ...attempt, check_runs: [...runs, run], validation_inputs: inputs };
    await this.state.commit(current, { ...state, attempts: state.attempts.map(item => item.id === id ? started : item) }, {
      type: 'technical-check-started', actor, attempt_id: id, check: run
    });
    const result = await this.executeCheck(this.artifacts, run, check.command)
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
        const missing = unit.technical_checks.filter(check =>
          (technicalKinds.includes(check.kind) || check.kind === 'playable-observation') && !results.get(check.id).evidence?.length);
        if (missing.length) throw new Error(`Validation checks need evidence: ${missing.map(check => check.id).join(', ')}.`);
      }
      await this.artifacts.verifyContent(plan.data, final || playable ? unitScope(plan.data.units, unit.id) : new Set([unit.id]));
    }
    const permissionDenied = [...currentRuns(attempt).values()].some(launchWasDenied);
    if (strict && (final || playable) && data.outcome === 'failed' && !data.failure && !permissionDenied) {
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
    const finished = {
      ...attempt, status: data.outcome, candidate_revision: data.candidate_revision,
      files: await this.artifacts.fingerprints(Object.keys(attempt.before)),
      result: { path: report.name, digest: report.digest }, evidence,
      ...(strict && data.outcome === 'failed' && data.failure ? { failure: data.failure } : {})
    };
    const repair = repairStateAfter(state, finished);
    const request = !permissionDenied && finished.failure?.action === 'replan'
      ? { attempt_id: id, actor, reason: finished.failure.reason } : undefined;
    await this.state.commit(current, {
      ...state, ...repair, replan_request: request, attempts: state.attempts.map(item => item.id === id ? finished : item)
    }, {
      type: 'attempt-finished', actor, attempt: finished, replan_request: request, repair_block: repair.repair_block
    });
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
