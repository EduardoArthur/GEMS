import { join } from 'node:path';

const integrations = {
  codex: { label: 'Codex', instructions: 'AGENTS.md', agents: '.codex/agents', extension: '.toml' },
  'claude-code': { label: 'Claude Code', instructions: 'CLAUDE.md', agents: '.claude/agents', extension: '.md' },
  cursor: {
    label: 'Cursor', instructions: '.cursor/rules/gems.mdc',
    frontmatter: '---\nalwaysApply: true\n---\n\n', agents: '.cursor/agents', extension: '.md'
  },
  vscode: {
    label: 'VS Code (GitHub Copilot)', instructions: '.github/copilot-instructions.md',
    agents: '.github/agents', extension: '.agent.md'
  },
  windsurf: {
    label: 'Windsurf', instructions: '.windsurf/rules/gems.md', frontmatter: '---\ntrigger: always_on\n---\n\n'
  },
  none: { label: 'Manual setup' }
};

export const ideChoices = Object.entries(integrations).map(([value, { label }]) => ({ value, name: label }));

export async function installIdeConfig(files, targetDir, ide, templatePath, agentSources) {
  const integration = integrations[ide];
  if (!integration.instructions) return [];

  const { instructions, agents, extension, frontmatter = '' } = integration;
  const artifacts = [instructions];
  if (agents) {
    for (const source of agentSources) {
      const id = source.split('/').at(-1).replace(/\.agent\.yaml$/, '');
      const name = id.startsWith('gems-') ? id : `gems-${id}`;
      const { metadata, menu } = await files.readYaml(join(targetDir, source));
      const relativePath = `${agents}/${name}${extension}`;
      const markdown = source.replace(/\.agent\.yaml$/, '.md');
      const implementer = menu?.some(({ trigger }) => trigger === 'implement');
      const args = [ide, name, metadata?.title || name, markdown, source, implementer];
      const content = agentDefinition(...args);
      const target = join(targetDir, relativePath);
      if (await files.exists(target) && (await files.readFile(target)).replaceAll('\r\n', '\n') === agentDefinition(...args, true)) {
        await files.writeFile(target, content);
      } else {
        await files.writeNewFile(target, content);
      }
      artifacts.push(relativePath);
    }
  }

  const template = (await files.readFile(templatePath)).trim();
  const body = ide === 'codex' ? template.replace('# GEMS migration instructions', '# GEMS instructions for Codex') : template;
  await writeInstructions(files, join(targetDir, instructions), body, frontmatter);
  return artifacts;
}

function agentDefinition(ide, name, description, markdown, source, implementer, legacy = false) {
  const context = [
    'Resolve project paths from the project root. Read _gems/_config/project-config.yaml for language and output settings.',
    `Read ${markdown} and its corresponding .agent.yaml before responding.`,
    'Use that persona, principles, and critical actions. Follow the instructions for the assigned command or workflow.'
  ];
  const previousScope = [
    'Follow the parent task scope. Do not show an activation menu or start an interactive workflow unless assigned.',
    'Return findings, proposed changes, or questions to the parent for the assigned step only. Leave file writes to the parent.',
    'The parent handles user interaction, decisions, workflow progression, and file writes.'
  ];
  const previousCoordinator = ['Handle GEMS commands in the main session. Resolve the requested command in the Orchestrator menu and follow it.'];
  const taskScope = ['Follow the assigned role and task scope. Report workflow questions to the Orchestrator.'];
  if (name === 'gems-orchestrator') {
    taskScope.push('Coordinate assignments and record decisions and handoffs. Never edit destination game files, copy assets, build, run tests, or write the equivalence verdict.');
  } else if (name === 'gems-equivalence-verifier') {
    taskScope.push('Use the existing candidate and test results. Run only missing equivalence scenarios. Write and submit the equivalence report. Leave project edits and builds with the implementer.');
  } else if (implementer) {
    taskScope.push('For implementation, edit only the assigned destination paths, copy scoped assets, and write the attempt report. Use gems attempt run for approved final build and test checks. For consultations, perform read-only analysis.');
  } else {
    taskScope.push('Produce only your assigned analysis, plan, or recommendation. Leave destination changes and build commands with the implementer.');
  }
  const instructions = legacy ? (ide !== 'codex' && name === 'gems-orchestrator' ? previousCoordinator : previousScope) : taskScope;
  if (ide === 'codex') {
    return [
      `name = ${JSON.stringify(name)}`,
      `description = ${JSON.stringify(description)}`,
      `developer_instructions = ${JSON.stringify([...context, ...instructions].join('\n'))}`,
      ''
    ].join('\n');
  }

  return [
    '---',
    `name: ${name}`,
    `description: ${JSON.stringify(description)}`,
    '---',
    '',
    ...context,
    `The YAML definition is at ${source}.`,
    ...instructions,
    ''
  ].join('\n');
}

async function writeInstructions(files, target, template, frontmatter) {
  const start = '<!-- gems:instructions:start -->';
  const end = '<!-- gems:instructions:end -->';
  const block = `${start}\n${template}\n${end}\n`;
  const current = await files.exists(target) ? await files.readFile(target) : '';
  const startIndex = current.indexOf(start);
  const endIndex = current.indexOf(end, startIndex + start.length);
  let content;
  if (startIndex !== -1 && endIndex !== -1) {
    content = current.slice(0, startIndex) + block.trimEnd() + current.slice(endIndex + end.length);
  } else if (!current || current.replaceAll('\r\n', '\n').trim() === template.replaceAll('\r\n', '\n').trim()) {
    content = frontmatter + block;
  } else {
    const header = frontmatter && !/^---\r?\n/.test(current) ? frontmatter : '';
    content = `${header}${current}\n\n${block}`;
  }
  await files.writeFile(target, content);
}
