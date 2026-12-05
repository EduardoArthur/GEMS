const inline = value => String(value).replace(/\s+/g, ' ').replace(/[\\`*_\[\]<>|]/g, '\\$&');

function appendDetails(lines, value, indent = '') {
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry && typeof entry === 'object') {
        lines.push(`${indent}-`);
        appendDetails(lines, entry, `${indent}  `);
      } else {
        lines.push(`${indent}- ${inline(entry)}`);
      }
    }
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      const label = inline(key.replaceAll('_', ' '));
      if (entry && typeof entry === 'object') {
        lines.push(`${indent}- **${label}**`);
        appendDetails(lines, entry, `${indent}  `);
      } else {
        lines.push(`${indent}- **${label}** · ${inline(entry)}`);
      }
    }
  } else {
    lines.push(`${indent}- ${inline(value)}`);
  }
}

export function renderPlanReview({ plan, digest }) {
  const lines = [`# Migration plan · ${inline(plan.revision)}`, '', `**Review SHA-256** \`${digest}\``, '',
    '## Strategy', '', inline(plan.strategy)];
  if (plan.validation_profile) lines.push('', `**Validation profile** · ${inline(plan.validation_profile)}`);
  if (plan.playable_validation_unit) lines.push('', `**First playable observation** · ${inline(plan.playable_validation_unit)}`);
  if (plan.final_validation_unit) lines.push('', `**Final build and tests** · ${inline(plan.final_validation_unit)}`);
  if (plan.route_mapping) {
    lines.push('', `**Route mapping** · ${inline(plan.route_mapping.file)} (SHA-256 \`${plan.route_mapping.sha256}\`): no recipe exists for this route, so this mapping is part of what you approve. Read it before approving.`);
  }

  if (plan.content_mappings) {
    const exceptions = plan.content_mappings.filter(mapping => mapping.mode === 'exception');
    const preserved = plan.content_mappings.length - exceptions.length;
    lines.push('', '## Original content', '', `**Preserved by copy, import, or adaptation** · ${preserved}`);
    if (exceptions.length) {
      lines.push('', '**Substitutions and exclusions requiring separate approval**', '');
      for (const item of exceptions) {
        const target = item.target ? ` → ${inline(item.target)}` : ' · excluded';
        lines.push(`- **${inline(item.source_id)}**${target} · ${inline(item.reason)}`);
      }
    }
  }

  lines.push('', '## Implementation units');
  for (const unit of plan.units) {
    lines.push('', `### ${inline(unit.id)}`, '');
    if (unit.description) lines.push(inline(unit.description), '');
    lines.push(`- **Dependencies** · ${unit.depends_on.map(inline).join(', ') || 'None'}`);
    if (unit.paths.length) lines.push('- **Destination paths**', ...unit.paths.map(path => `  - ${inline(path)}`));
    lines.push('- **Technical checks**');
    for (const check of unit.technical_checks) {
      lines.push(`  - **${inline(check.id)}** · ${check.kind ? `${inline(check.kind)} · ` : ''}${inline(check.procedure)}`);
      if (check.command) lines.push(`    - **Command arguments** · ${inline(JSON.stringify(check.command))}`);
    }
  }

  lines.push('', '## Equivalence criteria');
  for (const criterion of plan.criteria) {
    lines.push('', `### ${inline(criterion.id)}`, '',
      `- **Phase and status** · ${inline(criterion.phase)} · ${criterion.required ? 'Required' : 'Optional'}`,
      `- **Scenario** · ${inline(criterion.scenario)}`, `- **Method** · ${inline(criterion.method)}`,
      `- **Expected** · ${inline(criterion.expected)}`,
      `- **Tolerance** · ${criterion.tolerance === null ? 'No numerical tolerance specified' : inline(criterion.tolerance)}`);
  }

  for (const [key, heading] of Object.entries({
    reference: 'Reference', limitations: 'Limitations', decisions: 'Decisions and trade-offs',
    technical_review: 'Technical review', evidence_plan: 'Evidence plan'
  })) {
    if (plan[key] == null) continue;
    lines.push('', `## ${heading}`, '');
    appendDetails(lines, plan[key]);
  }
  return lines.join('\n');
}
