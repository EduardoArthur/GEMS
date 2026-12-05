import { passedAttempts } from './migration-contracts.js';

/**
 * The next action of the migration, decided from the recorded state alone. The Orchestrator asks GEMS
 * instead of re-reading every workflow to work out where the migration stands.
 *
 * @param facts { state, contract, setupExists, environment: { required, current, passed },
 *   inventory: { required, recorded }, sourceDescription?: { required, recorded, engine, languages }, diagnosisExists,
 *   routeMapping?: { required }, plan: { data, error } | null, lead }
 */
export function nextAction(facts) {
  const { state, contract = {}, lead } = facts;
  const blockers = (contract.blockers ?? []).slice(0, 3);
  const orchestrator = (action, extra = {}) => ({ role: 'Orquestrador', agent: 'gems-orchestrator', action, ...extra });
  const waits = { waits_for_developer: true };
  const advance = phase => orchestrator(`Show the ${phase} handoff and ask the developer to advance.`, {
    command: '*handoff', capability: 'run-phase-transition', cli: ['gems handoff', `gems advance --phase ${phase} --actor gems-orchestrator`], ...waits
  });

  if (state.phase === 'complete') return { phase: 'complete', role: 'Desenvolvedor', action: 'The migration is complete.' };
  const result = (() => {
    if (state.environment_block) {
      return orchestrator(`Show the developer the environment failure in ${state.environment_block.check_id ?? state.environment_block.unit_id}: ${state.environment_block.reason} Fix the machine or migration-environment.json, then run gems env check.`, {
        capability: 'route-failure', cli: ['gems env check'], ...waits
      });
    }
    if (state.repair_block) {
      return orchestrator(`Present the repair block on ${state.repair_block.unit_id} and ask the developer whether to authorize another correction or change the plan.`, {
        capability: 'route-failure', cli: ['gems attempt allow-retry --reason <developer reason> --actor gems-orchestrator', 'gems replan --reason <reason> --actor gems-orchestrator'], ...waits
      });
    }
    if (state.replan_request) {
      return orchestrator(`Explain the replanning request to the developer (${state.replan_request.reason}) and, with agreement, record it.`, {
        capability: 'route-failure', cli: ['gems replan --reason <reason> --actor gems-orchestrator'], ...waits
      });
    }

    if (state.phase === 'diagnosis') {
      if (!facts.setupExists) return orchestrator('Collect and confirm the migration setup with the developer.', { command: '*init', capability: 'configure-migration', ...waits });
      if (facts.environment?.required && !(facts.environment.current && facts.environment.passed)) {
        return orchestrator('Record the destination executables and commands in migration-environment.json and make gems env check pass.', {
          command: '*init', capability: 'verify-environment', cli: ['gems env check']
        });
      }
      if (facts.sourceDescription?.required && !facts.sourceDescription.recorded) {
        return { role: 'Analista de Origem', agent: 'gems-source-analyst', command: '*diagnose', capability: 'describe-source',
          action: `GEMS has no adapter for the source engine ${facts.sourceDescription.engine}: describe it in source-description.json from the template, then inventory the source. Languages GEMS reads: ${facts.sourceDescription.languages.join(', ')}; give a declaration pattern for any other.`,
          cli: ['gems source scan'] };
      }
      if (facts.inventory?.required && !facts.inventory.recorded) {
        return { role: 'Analista de Origem', agent: 'gems-source-analyst', command: '*diagnose', capability: 'inventory-source', action: 'Inventory the source.', cli: ['gems source scan'] };
      }
      if (!facts.diagnosisExists || !contract.passed) {
        return {
          role: 'Analista de Origem', agent: 'gems-source-analyst', command: '*diagnose', capability: 'diagnose-behavior',
          action: facts.diagnosisExists ? 'Resolve the diagnosis blockers.' : 'Write migration-diagnosis.json from the inventory and the in-scope scripts.'
        };
      }
      return advance('diagnosis');
    }

    if (state.phase === 'planning') {
      const plan = facts.plan;
      const stale = plan?.data && plan.data.revision === state.replace_plan_revision;
      if (!plan?.data || stale) {
        const mapping = facts.routeMapping?.required && !plan?.data?.route_mapping
          ? ' No recipe exists for this route: write route-mapping.md from the template first and reference it in the plan as route_mapping.' : '';
        return {
          role: 'Planejador de Migração', agent: 'gems-migration-planner', command: '*plan', capability: mapping ? 'assess-route' : 'plan-units',
          action: (stale ? `Write a new plan revision; ${plan.data.revision} was replaced.` : plan?.error ? 'Fix the plan so gems plan review accepts it.' : 'Write migration-plan.json.') + mapping,
          ...(plan?.error && { blockers: [plan.error] })
        };
      }
      if (!state.approval) return orchestrator(`Present plan ${plan.data.revision} for the developer's approval.`, { command: '*review', capability: 'obtain-approval', cli: ['gems plan review'], ...waits });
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
            command: '*review-validation', capability: 'obtain-approval', cli: [`gems attempt review-validation ${open.id}`], attempt: open.id, ...waits
          });
        }
        if (open.unit_id === finalId) {
          return { ...implementer, command: '*implement', capability: 'deliver-candidate', unit: open.unit_id, attempt: open.id,
            action: 'Run the approved build, then the test, record the report and finish the attempt.',
            cli: [`gems attempt run ${open.id} --check <build id> --actor ${lead}`, `gems attempt run ${open.id} --check <test id> --actor ${lead}`, `gems attempt finish ${open.id} --actor ${lead}`] };
        }
        return { ...implementer, command: '*implement', capability: 'port-unit', unit: open.unit_id, attempt: open.id,
          action: `Continue unit ${open.unit_id}: transfer its originals, port the mapped code, pass the quick check and finish.`,
          cli: ['gems assets transfer --actor <you>', 'gems check quick', `gems attempt finish ${open.id} --actor ${lead}`] };
      }
      if (contract.passed) return advance('implementation');
      const passed = passedAttempts(units, state.attempts);
      const ready = units.find(unit => !passed.get(unit.id) && unit.depends_on.every(id => passed.get(id)));
      if (ready) {
        return { ...implementer, command: '*implement', capability: ready.id === finalId ? 'deliver-candidate' : 'port-unit', unit: ready.id,
          action: ready.id === finalId ? 'Open the final validation attempt and return it for the developer\'s approval.' : `Open an attempt for unit ${ready.id}.`,
          cli: [`gems attempt start --unit ${ready.id} --actor ${lead}`] };
      }
      return { ...implementer, command: '*implement', capability: 'port-unit',
        action: 'Every unit passed but the handoff is blocked. Fix the blockers in the unit that owns the files.' };
    }

    if (state.phase === 'verification') {
      if (contract.passed) return advance('verification');
      return { role: 'Verificador de Equivalência', agent: 'gems-equivalence-verifier', command: '*verify', capability: 'judge-equivalence',
        action: 'Evaluate every criterion for the current candidate and submit the report.', cli: ['gems verification submit --actor gems-equivalence-verifier'] };
    }
    return orchestrator(`Unknown phase ${state.phase}. Run gems status.`);
  })();
  return { phase: state.phase, ...result, ...(blockers.length && !result.blockers && !result.waits_for_developer && { blockers }) };
}
