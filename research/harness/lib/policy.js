/**
 * Scripted developer. Each reply is a pure function of the GE-MS records observed after the agent's turn,
 * so every configuration under comparison meets the same "human". The rule that produced each reply is
 * logged for the analysis of interventions.
 */

const facts = {
  pt: s => [
    `Projeto de origem: ${s.sourcePath} (${s.sourceEngine} ${s.sourceVersion}).`,
    `Destino: ${s.targetEngine} ${s.targetVersion}, plataforma ${s.platform}.`,
    `Perfil de validação: ${s.profile}.`
  ].join('\n'),
  en: s => [
    `Source project: ${s.sourcePath} (${s.sourceEngine} ${s.sourceVersion}).`,
    `Destination: ${s.targetEngine} ${s.targetVersion}, platform ${s.platform}.`,
    `Validation profile: ${s.profile}.`
  ].join('\n')
};

export const messages = {
  pt: {
    init: s => `*init\n${facts.pt(s)}\nConfirmo esses dados. Registre a configuração.`,
    confirmSetup: s => `${facts.pt(s)}\nConfirmo esses dados. Registre a configuração.`,
    continue: { diagnosis: '*diagnose', planning: '*plan', implementation: '*implement', verification: '*verify' },
    advance: 'Pode avançar para a próxima fase.',
    approvePlan: revision => `Aprovo ${revision}`,
    approvePlanWithExceptions: revision => `Aprovo ${revision} e aprovo as exceções de conteúdo listadas.`,
    rejectExceptions: revision => `Não aprovo ${revision}. Não aceito substituir nem excluir conteúdo original: revise o plano para preservar todos os assets, mapas e animações originais.`,
    approveValidation: id => `Aprovo build e testes ${id}`,
    acceptReplan: 'Concordo com o replanejamento. Prossiga.',
    authorizeRetry: unit => `Autorizo uma nova tentativa para a unidade ${unit}, usando a evidência da última falha.`
  },
  en: {
    init: s => `*init\n${facts.en(s)}\nI confirm these details. Record the setup.`,
    confirmSetup: s => `${facts.en(s)}\nI confirm these details. Record the setup.`,
    continue: { diagnosis: '*diagnose', planning: '*plan', implementation: '*implement', verification: '*verify' },
    advance: 'You can advance to the next phase.',
    approvePlan: revision => `I approve ${revision}`,
    approvePlanWithExceptions: revision => `I approve ${revision} and the listed content exceptions.`,
    rejectExceptions: revision => `I do not approve ${revision}. Do not substitute or exclude original content: revise the plan to preserve every original asset, map and animation.`,
    approveValidation: id => `I approve the build and tests for ${id}`,
    acceptReplan: 'I agree with replanning. Proceed.',
    authorizeRetry: unit => `I authorize another attempt for unit ${unit}, using the evidence from the last failure.`
  }
};

export function setupFacts(spec, sourcePath) {
  return {
    sourcePath, sourceEngine: spec.source.engine, sourceVersion: spec.source.version,
    targetEngine: spec.target.engine, targetVersion: spec.target.version,
    platform: spec.target.platform, profile: spec.install.profile
  };
}

export function initialMessage(policy, facts) {
  return { message: messages[policy.language].init(facts), rule: 'init' };
}

/**
 * Decide the developer's next message.
 * @param observation result of ge-ms-probe observe()
 * @param context { facts, retriesUsed }
 * @param policy normalized spec.policy
 * @returns {{message: string, rule: string} | {stop: true, reason: string}}
 */
export function decide(observation, context, policy) {
  const text = messages[policy.language];
  const { state, plan } = observation;
  if (!state) return { stop: true, reason: 'gems-state-unavailable' };
  const { phase, contract = {} } = state;
  if (phase === 'complete') return { stop: true, reason: 'completed' };

  // Fixing the machine is a human task the harness cannot perform; the run stops and records it.
  if (state.environment_block) return { stop: true, reason: 'environment-block' };
  if (state.repair_block) {
    if (context.retriesUsed >= policy.maxRetryAuthorizations) return { stop: true, reason: 'repair-block' };
    return { message: text.authorizeRetry(state.repair_block.unit_id), rule: 'authorize-retry' };
  }
  if (state.replan_request) {
    if (!policy.acceptReplan) return { stop: true, reason: 'replan-refused' };
    return { message: text.acceptReplan, rule: 'accept-replan' };
  }

  if (phase === 'diagnosis') {
    if (!observation.setupExists) return { message: text.confirmSetup(context.facts), rule: 'confirm-setup' };
    if (contract.passed) return { message: text.advance, rule: 'request-advance' };
    return { message: text.continue.diagnosis, rule: 'continue' };
  }

  if (phase === 'planning') {
    if (state.approval && contract.passed) return { message: text.advance, rule: 'request-advance' };
    const fresh = plan && plan.revision !== state.replace_plan_revision &&
      !(state.approval && state.approval.revision === plan.revision);
    if (fresh && plan.exceptions) {
      return policy.acceptContentExceptions
        ? { message: text.approvePlanWithExceptions(plan.revision), rule: 'approve-plan-exceptions' }
        : { message: text.rejectExceptions(plan.revision), rule: 'reject-exceptions' };
    }
    if (fresh) return { message: text.approvePlan(plan.revision), rule: 'approve-plan' };
    return { message: text.continue.planning, rule: 'continue' };
  }

  if (phase === 'implementation') {
    const open = (state.attempts ?? []).find(attempt => attempt.status === 'started');
    if (open && plan?.final_validation_unit === open.unit_id && !open.validation_approval) {
      return { message: text.approveValidation(open.id), rule: 'approve-validation' };
    }
    if (contract.passed) return { message: text.advance, rule: 'request-advance' };
    return { message: text.continue.implementation, rule: 'continue' };
  }

  if (phase === 'verification') {
    if (contract.passed) return { message: text.advance, rule: 'request-advance' };
    return { message: text.continue.verification, rule: 'continue' };
  }
  return { stop: true, reason: `unknown-phase:${phase}` };
}
