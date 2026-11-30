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

  lines.push('', '## Implementation units');
  for (const unit of plan.units) {
    lines.push('', `### ${inline(unit.id)}`, '');
    if (unit.description) lines.push(inline(unit.description), '');
    lines.push(`- **Dependencies** · ${unit.depends_on.map(inline).join(', ') || 'None'}`);
    lines.push('- **Destination paths**', ...unit.paths.map(path => `  - ${inline(path)}`));
    lines.push('- **Technical checks**', ...unit.technical_checks.map(check => `  - **${inline(check.id)}** · ${inline(check.procedure)}`));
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
    reference: 'Reference', decisions: 'Decisions and trade-offs', technical_review: 'Technical review', evidence_plan: 'Evidence plan'
  })) {
    if (plan[key] == null) continue;
    lines.push('', `## ${heading}`, '');
    appendDetails(lines, plan[key]);
  }
  return lines.join('\n');
}
