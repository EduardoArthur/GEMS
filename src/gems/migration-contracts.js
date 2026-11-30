import { separatedExecution, technicalKinds } from './technical-checks.js';

export const handoffs = {
  diagnosis: {
    next: 'planning', recipient: 'Migration Planner',
    artifacts: ['migration-setup.json', 'migration-diagnosis.json'],
    checks: 'Project setup, source directory, diagnosis coverage, reference scenarios, and unresolved blockers.'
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

function validateUnits({ units, final_validation_unit: finalId }, artifacts, separateRoles) {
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
  if (!finalId) {
    if (separateRoles) throw new Error('Declare a final validation unit before approving this plan.');
    return;
  }

  const final = indexed.get(finalId);
  if (!final) throw new Error(`Unknown final validation unit: ${finalId}.`);
  const prerequisites = new Set();
  function collect(id) {
    if (prerequisites.has(id)) return;
    prerequisites.add(id);
    for (const dependency of indexed.get(id).depends_on) collect(dependency);
  }
  collect(finalId);
  if (prerequisites.size !== units.length) throw new Error(`Final validation unit ${finalId} must depend on every other unit, directly or indirectly.`);

  for (const unit of units) {
    for (const check of unit.technical_checks) {
      if (!check.kind) throw new Error(`Declare a kind for check ${check.id} in unit ${unit.id}.`);
      const technical = technicalKinds.includes(check.kind);
      if (unit !== final && technical) {
        throw new Error(`Schedule ${check.kind} check ${check.id} in final validation unit ${finalId}.`);
      }
      if (separateRoles && technical && !check.command) throw new Error(`Give final check ${check.id} an executable command.`);
      if (separateRoles && !technical && check.command) throw new Error(`Only final build and test checks may declare commands: ${check.id}.`);
    }
  }
  const finalKinds = new Set(final.technical_checks.map(check => check.kind));
  if (!finalKinds.has('build') || !finalKinds.has('test')) {
    throw new Error(`Final validation unit ${finalId} must include a build and a test check.`);
  }
}

export class MigrationContracts {
  constructor(artifacts) {
    this.artifacts = artifacts;
  }

  async diagnosis(state) {
    const setup = await this.artifacts.read('setup');
    await this.artifacts.verifySource(setup.data);
    const diagnosis = await this.artifacts.read('diagnosis');
    if (diagnosis.data.blockers.length) throw new Error(diagnosis.data.blockers.join('\n'));
    if (!state.diagnosis && !diagnosis.data.reference_scenarios?.length) {
      throw new Error('Record at least one reproducible reference scenario before handing off the diagnosis.');
    }
    const input = { setup: setup.digest, diagnosis: diagnosis.digest, source_revision: diagnosis.data.source_revision };
    if (setup.data.validation_profile) input.validation_profile = setup.data.validation_profile;
    if (state.diagnosis && (input.setup !== state.diagnosis.setup || input.diagnosis !== state.diagnosis.diagnosis)) {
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
    validateUnits(plan.data, this.artifacts, policy === separatedExecution);
    indexBy(plan.data.criteria, 'id', 'criterion');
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
    return { plan, candidate: { attempt_id: last.id, revision: last.candidate_revision } };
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
      if (phase === 'implementation') details = { candidate: (await this.implementation(state)).candidate };
      if (phase === 'verification') details = await this.verification(state);
      if (!nextPhase[phase]) throw new Error(`Unknown migration phase: ${phase}.`);
      return { phase, next: nextPhase[phase], passed: true, blockers: [], details };
    } catch (error) {
      return { phase, next: nextPhase[phase], passed: false, blockers: error.message.split('\n') };
    }
  }
}
