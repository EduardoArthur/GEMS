import { join } from 'node:path';
import { assistant, assistants } from '../../../src/ge-ms/assistants.js';

export const ideChoices = assistants.map(({ id, label }) => ({ value: id, name: label }));

function scopeLines(name, implementer) {
  const scope = ['Follow the assigned role and task scope. Report workflow questions to the Orchestrator.'];
  if (name === 'ge-ms-orchestrator') {
    scope.push('Coordinate assignments and record decisions and handoffs. Never edit destination game files, copy assets, build, run tests, or write the equivalence verdict.');
  } else if (name === 'ge-ms-equivalence-verifier') {
    scope.push('Use the existing candidate and test results. Run only missing equivalence scenarios. Write and submit the equivalence report. Leave project edits and builds with the implementer.');
  } else if (implementer) {
    scope.push('For implementation, edit only the assigned destination paths, copy scoped assets, and write the attempt report. Use ge-ms attempt run for approved final build and test checks. For consultations, perform read-only analysis.');
  } else {
    scope.push('Produce only your assigned analysis, plan, or recommendation. Leave destination changes and build commands with the implementer.');
  }
  return scope;
}

function agentDefinition(format, { name, description, markdown, source, scope }) {
  const context = [
    'Resolve project paths from the project root. Read _ge-ms/_config/project-config.yaml for language and output settings.',
    `Read ${markdown} and its corresponding .agent.yaml before responding.`,
    'Use that persona, principles, and critical actions. Follow the instructions for the assigned command or workflow.'
  ];
  if (format === 'toml') {
    return [
      `name = ${JSON.stringify(name)}`,
      `description = ${JSON.stringify(description)}`,
      `developer_instructions = ${JSON.stringify([...context, ...scope].join('\n'))}`,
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
    ...scope,
    ''
  ].join('\n');
}

export async function installIdeConfig(files, targetDir, ide, templatePath, agentSources) {
  const integration = assistant(ide);
  if (!integration?.instructions) return [];

  const { instructions, agents, agentFormat, extension, frontmatter = '', notes = [] } = integration;
  const artifacts = [instructions];
  if (agents) {
    for (const source of agentSources) {
      const id = source.split('/').at(-1).replace(/\.agent\.yaml$/, '');
      const name = id.startsWith('ge-ms-') ? id : `ge-ms-${id}`;
      const { metadata, menu } = await files.readYaml(join(targetDir, source));
      const relativePath = `${agents}/${name}${extension}`;
      await files.writeNewFile(join(targetDir, relativePath), agentDefinition(agentFormat, {
        name, description: metadata.title, markdown: source.replace(/\.agent\.yaml$/, '.md'), source,
        scope: scopeLines(name, menu.some(({ trigger }) => trigger === 'implement'))
      }));
      artifacts.push(relativePath);
    }
  }

  const template = (await files.readFile(templatePath)).trim();
  const body = notes.length ? `${template}\n\n## ${integration.label}\n\n${notes.map(note => `- ${note}`).join('\n')}` : template;
  await writeInstructions(files, join(targetDir, instructions), body, frontmatter);
  return artifacts;
}

async function writeInstructions(files, target, template, frontmatter) {
  const start = '<!-- ge-ms:instructions:start -->';
  const end = '<!-- ge-ms:instructions:end -->';
  const block = `${start}\n${template}\n${end}\n`;
  const current = await files.exists(target) ? await files.readFile(target) : '';
  const startIndex = current.indexOf(start);
  const endIndex = current.indexOf(end, startIndex + start.length);
  let content;
  if (startIndex !== -1 && endIndex !== -1) {
    content = current.slice(0, startIndex) + block.trimEnd() + current.slice(endIndex + end.length);
  } else if (!current) {
    content = frontmatter + block;
  } else {
    const header = frontmatter && !/^---\r?\n/.test(current) ? frontmatter : '';
    content = `${header}${current}\n\n${block}`;
  }
  await files.writeFile(target, content);
}
