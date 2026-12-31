import { passedAttempts } from './migration-contracts.js';

/**
 * The next action of the migration, decided from the recorded state alone. The Orchestrator asks GE-MS
 * instead of re-reading every workflow to work out where the migration stands.
 *
 * @param facts { state, contract, lead, setupExists, environmentPassed, sourceDescription?: { recorded, engine, languages },
 *   diagnosisExists, needsRouteMapping, plan: { data, error } | null }
 */
export function nextAction(facts) {
  const { state, contract = {}, lead } = facts;
  const blockers = (contract.blockers ?? []).slice(0, 3);
  const orchestrator = (action, extra = {}) => ({ role: 'Orquestrador', agent: 'ge-ms-orchestrator', action, ...extra });
  const waits = { waits_for_developer: true };
  const advance = phase => orchestrator(`Show the ${phase} handoff and ask the developer to advance.`, {
    command: '*handoff', capability: 'run-phase-transition', cli: ['ge-ms handoff', `ge-ms advance --phase ${phase} --actor ge-ms-orchestrator`], ...waits
  });

  if (state.phase === 'complete') return { phase: 'complete', role: 'Desenvolvedor', action: 'The migration is complete.' };
  const result = (() => {
    if (state.environment_block) {
      return orchestrator(`Show the developer the environment failure in ${state.environment_block.check_id ?? state.environment_block.unit_id}: ${state.environment_block.reason} Fix the machine or migration-environment.json, then run ge-ms env check.`, {
        capability: 'route-failure', cli: ['ge-ms env check'], ...waits
      });
    }
    if (state.repair_block) {
      return orchestrator(`Present the repair block on ${state.repair_block.unit_id} and ask the developer whether to authorize another correction or change the plan.`, {
        capability: 'route-failure', cli: ['ge-ms attempt allow-retry --reason <developer reason> --actor ge-ms-orchestrator', 'ge-ms replan --reason <reason> --actor ge-ms-orchestrator'], ...waits
      });
    }
    if (state.replan_request) {
      return orchestrator(`Explain the replanning request to the developer (${state.replan_request.reason}) and, with agreement, record it.`, {
        capability: 'route-failure', cli: ['ge-ms replan --reason <reason> --actor ge-ms-orchestrator'], ...waits
      });
    }

    if (state.phase === 'diagnosis') {
      if (!facts.setupExists) return orchestrator('Collect and confirm the migration setup with the developer.', { command: '*init', capability: 'configure-migration', ...waits });
      if (!facts.environmentPassed) {
        return orchestrator('Record the destination executables and commands in migration-environment.json and make ge-ms env check pass.', {
          command: '*init', capability: 'verify-environment', cli: ['ge-ms env check']
        });
      }
      if (facts.sourceDescription && !facts.sourceDescription.recorded) {
        return { role: 'Analista de Origem', agent: 'ge-ms-source-analyst', command: '*diagnose', capability: 'describe-source',
          action: `GE-MS has no adapter for the source engine ${facts.sourceDescription.engine}: describe it in source-description.json from the template, then inventory the source. Languages GE-MS reads: ${facts.sourceDescription.languages.join(', ')}; give a declaration pattern for any other.`,
          cli: ['ge-ms source scan'] };
      }
      if (!state.source_inventory) {
        return { role: 'Analista de Origem', agent: 'ge-ms-source-analyst', command: '*diagnose', capability: 'inventory-source', action: 'Inventory the source.', cli: ['ge-ms source scan'] };
      }
      if (!facts.diagnosisExists || !contract.passed) {
        return {
          role: 'Analista de Origem', agent: 'ge-ms-source-analyst', command: '*diagnose', capability: 'diagnose-behavior',
          action: facts.diagnosisExists ? 'Resolve the diagnosis blockers.' : 'Write migration-diagnosis.json from the inventory and the in-scope scripts.'
        };
      }
      return advance('diagnosis');
    }

    if (state.phase === 'planning') {
      const plan = facts.plan;
      const stale = plan?.data && plan.data.revision === state.replace_plan_revision;
      if (!plan?.data || stale) {
        const mapping = facts.needsRouteMapping && !plan?.data?.route_mapping
          ? ' No recipe exists for this route: write route-mapping.md from the template first and reference it in the plan as route_mapping.' : '';
        return {
          role: 'Planejador de Migração', agent: 'ge-ms-migration-planner', command: '*plan', capability: mapping ? 'assess-route' : 'plan-units',
          action: (stale ? `Write a new plan revision; ${plan.data.revision} was replaced.` : plan?.error ? 'Fix the plan so ge-ms plan review accepts it.' : 'Write migration-plan.json.') + mapping,
          ...(plan?.error && { blockers: [plan.error] })
        };
      }
      if (!state.approval) return orchestrator(`Present plan ${plan.data.revision} for the developer's approval.`, { command: '*review', capability: 'obtain-approval', cli: ['ge-ms plan review'], ...waits });
      if (contract.passed) return advance('planning');
      return orchestrator('The approved plan no longer matches its approval. Present it again.', { command: '*review', capability: 'obtain-approval', ...waits });
    }

    if (state.phase === 'implementation') {
      const units = facts.plan?.data?.units ?? [];
      const finalId = facts.plan?.data?.final_validation_unit;
      const implementer = { role: 'Especialista de Destino', agent: lead };
      const open = state.attempts.find(attempt => attempt.status === 'started');
      if (open) {
        if (open.unit_id === finalId && !open.validation_approval) {
          return orchestrator(`Present the final build and test of attempt ${open.id} for the developer's approval.`, {
            command: '*review-validation', capability: 'obtain-approval', cli: [`ge-ms attempt review-validation ${open.id}`], attempt: open.id, ...waits
          });
        }
        if (open.unit_id === finalId) {
          return { ...implementer, command: '*implement', capability: 'deliver-candidate', unit: open.unit_id, attempt: open.id,
            action: 'Run the approved build, then the test, record the report and finish the attempt.',
            cli: [`ge-ms attempt run ${open.id} --check <build id> --actor ${lead}`, `ge-ms attempt run ${open.id} --check <test id> --actor ${lead}`, `ge-ms attempt finish ${open.id} --actor ${lead}`] };
        }
        return { ...implementer, command: '*implement', capability: 'port-unit', unit: open.unit_id, attempt: open.id,
          action: `Continue unit ${open.unit_id}: transfer its originals, port the mapped code, pass the quick check and finish.`,
          cli: ['ge-ms assets transfer --actor <you>', 'ge-ms check quick', `ge-ms attempt finish ${open.id} --actor ${lead}`] };
      }
      if (contract.passed) return advance('implementation');
      const passed = passedAttempts(units, state.attempts);
      const ready = units.find(unit => !passed.get(unit.id) && unit.depends_on.every(id => passed.get(id)));
      if (ready) {
        return { ...implementer, command: '*implement', capability: ready.id === finalId ? 'deliver-candidate' : 'port-unit', unit: ready.id,
          action: ready.id === finalId ? 'Open the final validation attempt and return it for the developer\'s approval.' : `Open an attempt for unit ${ready.id}.`,
          cli: [`ge-ms attempt start --unit ${ready.id} --actor ${lead}`] };
      }
      return { ...implementer, command: '*implement', capability: 'port-unit',
        action: 'Every unit passed but the handoff is blocked. Fix the blockers in the unit that owns the files.' };
    }

    if (state.phase === 'verification') {
      if (contract.passed) return advance('verification');
      return { role: 'Verificador de Equivalência', agent: 'ge-ms-equivalence-verifier', command: '*verify', capability: 'judge-equivalence',
        action: 'Evaluate every criterion for the current candidate and submit the report.', cli: ['ge-ms verification submit --actor ge-ms-equivalence-verifier'] };
    }
    return orchestrator(`Unknown phase ${state.phase}. Run ge-ms status.`);
  })();
  return { phase: state.phase, ...result, ...(blockers.length && !result.blockers && !result.waits_for_developer && { blockers }) };
}
