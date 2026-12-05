/**
 * Compiles agent YAML definitions to Markdown format for IDE consumption
 */

import { join } from 'path';
import { FileManager } from './file-manager.js';

export class AgentCompiler {
  constructor({ additionalInstructions = '' } = {}) {
    this.fileManager = new FileManager();
    this.additionalInstructions = additionalInstructions;
  }

  /**
   * Compile all agents in a directory
   */
  async compileAll(agentsDir) {
    if (!await this.fileManager.exists(agentsDir)) {
      return [];
    }

    const yamlFiles = await this.fileManager.listFiles(agentsDir, '.agent.yaml');
    const compiled = [];

    for (const file of yamlFiles) {
      const sourcePath = join(agentsDir, file);
      const targetPath = join(agentsDir, file.replace('.agent.yaml', '.md'));
      
      await this.compile(sourcePath, targetPath);
      compiled.push(targetPath);
    }

    return compiled;
  }

  /**
   * Compile a single agent YAML to Markdown
   */
  async compile(sourcePath, targetPath) {
    const agentYaml = await this.fileManager.readYaml(sourcePath);
    const markdown = this.generateMarkdown(agentYaml);
    await this.fileManager.writeFile(targetPath, markdown);
  }

  /**
   * Generate Markdown from agent YAML
   */
  generateMarkdown(agent) {
    const meta = agent.metadata || {};
    const persona = agent.persona || {};
    const menu = agent.menu || [];
    const criticalActions = agent.critical_actions || [];
    const memories = agent.memories || [];

    let md = '';

    // Header with XML-like structure for IDE parsing
    md += `# ${meta.name || 'Agent'}\n\n`;
    md += `> ${meta.title || 'AI Agent'} ${meta.icon || '🤖'}\n\n`;

    md += '> Read `_gems/_config/project-config.yaml` for the installed destination.\n\n';

    // Agent Identity Block
    md += '<agent_identity>\n';
    md += `name: ${meta.name || 'Agent'}\n`;
    md += `title: ${meta.title || 'AI Agent'}\n`;
    md += `module: ${meta.module || 'core'}\n`;
    md += '</agent_identity>\n\n';

    // Persona Section
    md += '## Persona\n\n';
    md += '<persona>\n';
    md += `<role>${persona.role || 'AI Assistant'}</role>\n`;
    md += `<identity>\n${persona.identity || 'A helpful AI assistant.'}\n</identity>\n`;
    md += `<communication_style>\n${persona.communication_style || 'Professional and helpful.'}\n</communication_style>\n`;
    
    if (persona.principles && persona.principles.length > 0) {
      md += '<principles>\n';
      for (const principle of persona.principles) {
        md += `- ${principle}\n`;
      }
      md += '</principles>\n';
    }
    md += '</persona>\n\n';

    // Critical Actions
    if (criticalActions.length > 0) {
      md += '## Critical Actions\n\n';
      md += '<critical_actions>\n';
      md += 'Execute these actions before responding:\n\n';
      for (const action of criticalActions) {
        md += `- ${action}\n`;
      }
      md += '</critical_actions>\n\n';
    }

    // Memories
    if (memories.length > 0) {
      md += '## Memories\n\n';
      md += '<memories>\n';
      md += 'Context to remember:\n\n';
      for (const memory of memories) {
        md += `- ${memory}\n`;
      }
      md += '</memories>\n\n';
    }

    // Menu Section
    md += '## Commands\n\n';
    md += '<menu>\n';
    md += 'Available commands (type the trigger to execute):\n\n';
    md += '| Command | Description |\n';
    md += '|---------|-------------|\n';
    
    for (const item of menu) {
      const trigger = `*${item.trigger}`;
      md += `| \`${trigger}\` | ${item.description || 'No description'} |\n`;
    }
    
    // Add default commands
    md += '| `*help` | Show this menu |\n';
    md += '| `*chat` | Free conversation mode |\n';
    md += '</menu>\n\n';

    // Workflow References
    md += '## Workflow References\n\n';
    md += '<workflows>\n';
    for (const item of menu) {
      if (item.workflow) {
        md += `- \`*${item.trigger}\` → \`${item.workflow}\`\n`;
      }
    }
    md += '</workflows>\n\n';

    const specialistRoutes = menu.filter(item => item.delegate_to);
    if (specialistRoutes.length > 0) {
      md += '## Specialist Routes\n\n';
      for (const { trigger, delegate_to: specialist } of specialistRoutes) {
        md += `- \`*${trigger}\` → \`${specialist}\`\n`;
      }
      md += '\n';
    }

    md += this.contextSection(agent);

    const capabilities = agent.capabilities || {};
    const inlineActions = menu.filter(item =>
      (item.action?.startsWith('#') && agent.actions?.[item.action.slice(1)]) || capabilities[item.capability]);
    const used = new Set();
    if (inlineActions.length > 0) {
      md += '## Command Instructions\n\n';
      for (const { trigger, action, capability } of inlineActions) {
        md += `### \`*${trigger}\`\n\n`;
        const text = action?.startsWith('#') ? agent.actions?.[action.slice(1)] : null;
        if (text) md += `${text.trim()}\n\n`;
        if (capabilities[capability]) {
          md += this.capabilitySection(capability, capabilities[capability]);
          used.add(capability);
        }
      }
    }
    const remaining = Object.entries(capabilities).filter(([id]) => !used.has(id));
    if (remaining.length > 0) {
      md += '## Capabilities\n\n';
      for (const [id, capability] of remaining) md += this.capabilitySection(id, capability, '###');
    }

    md += this.additionalInstructions;

    // Instructions for IDE
    md += '---\n\n';
    md += '## How to Use\n\n';
    md += '1. Load this agent in your IDE\n';
    md += '2. Type a command from the menu above (e.g., `*help`)\n';
    md += '3. Follow the command or workflow instructions\n';
    md += '4. Use `*chat` for free conversation\n\n';

    // Footer
    md += '---\n';
    md += '*Generated by GEMS Agent Compiler*\n';

    return md;
  }

  /**
   * Role in the migration model and the files the agent reads or must not read.
   */
  contextSection(agent) {
    let md = '';
    if (agent.model) {
      md += '## Role in the Migration Model\n\n';
      md += `- **Agent type** · ${agent.model.role}\n`;
      md += `- **Capabilities** · ${agent.model.capabilities.join(', ')}\n`;
      if (agent.model.status) md += `- **Trace status** · ${agent.model.status}\n`;
      md += '\n';
    }
    if (agent.reads?.length || agent.never_read?.length) {
      md += '## Context\n\n';
      if (agent.reads?.length) md += `Read only what the step needs:\n\n${agent.reads.map(item => `- ${item}`).join('\n')}\n\n`;
      if (agent.never_read?.length) md += `Do not read:\n\n${agent.never_read.map(item => `- ${item}`).join('\n')}\n\n`;
    }
    return md;
  }

  /**
   * One standard operating procedure: goal, inputs, numbered steps, definition of done, rejection criteria.
   */
  capabilitySection(id, capability, heading = '####') {
    const list = (items, prefix = '- ') => items.map(item => `${prefix}${item}`).join('\n');
    let md = `${heading} Capability \`${id}\`\n\n${capability.goal.trim()}\n\n`;
    if (capability.inputs?.length) md += `**Inputs**\n\n${list(capability.inputs)}\n\n`;
    if (capability.knowledge?.length) md += `**Knowledge to load**\n\n${list(capability.knowledge)}\n\n`;
    md += `**Steps**\n\n${capability.steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}\n\n`;
    md += `**Done when**\n\n${list(capability.done_when, '- [ ] ')}\n\n`;
    if (capability.reject_if?.length) md += `**Reject the result if**\n\n${list(capability.reject_if)}\n\n`;
    if (capability.escalate?.length) md += `**Escalate**\n\n${list(capability.escalate)}\n\n`;
    if (capability.output) md += `**Output** · ${capability.output.trim()}\n\n`;
    return md;
  }

  /**
   * Validate agent YAML structure
   */
  validate(agent) {
    const errors = [];

    if (!agent.metadata) {
      errors.push('Missing metadata section');
    } else {
      if (!agent.metadata.name) errors.push('Missing metadata.name');
      if (!agent.metadata.title) errors.push('Missing metadata.title');
    }

    if (!agent.persona) {
      errors.push('Missing persona section');
    } else {
      if (!agent.persona.role) errors.push('Missing persona.role');
    }

    if (!agent.menu || agent.menu.length === 0) {
      errors.push('Menu must have at least one item');
    }

    return {
      valid: errors.length === 0,
      errors
    };
  }
}
