import { claudeUsage } from './assistants/claude-usage.js';
import { codexUsage } from './assistants/codex-usage.js';

/**
 * Assistant integrations. Each one says where GEMS writes the project instructions and the agent
 * registrations, in which format, and, when the assistant keeps local session logs, how to read their
 * token usage. The installer and the usage commands ask the descriptor; they never compare assistant IDs.
 *
 *   instructions   project instructions file; GEMS manages its own block between markers
 *   frontmatter    header the instructions file needs
 *   agents         folder for agent registrations; absent when the assistant has no native agents
 *   agentFormat    'toml' (name, description, developer_instructions) or 'markdown' (frontmatter and body)
 *   extension      file extension of an agent registration
 *   notes          assistant-specific lines added to its instructions block, such as which question tool waits
 *   usage          token usage reader: { label, sources, validSession, currentSession, findSessionLogs,
 *                  readSamples, collect } and, when subagents keep their own sessions, childSessions
 *                  (see assistants/codex-usage.js and assistants/claude-usage.js)
 */
export const assistants = [
  {
    id: 'codex', label: 'Codex', instructions: 'AGENTS.md', agents: '.codex/agents', agentFormat: 'toml', extension: '.toml', usage: codexUsage,
    notes: ['For short choices, use `AskUserQuestion` or `request_user_input`, whichever the session offers: both wait for the answer and show the suggested options. `request_user_input_async` does not wait, so ask in chat when only the asynchronous form is available.']
  },
  {
    id: 'claude-code', label: 'Claude Code', instructions: 'CLAUDE.md', agents: '.claude/agents', agentFormat: 'markdown', extension: '.md', usage: claudeUsage,
    notes: ['For short choices, `AskUserQuestion` waits for the answer.']
  },
  {
    id: 'cursor', label: 'Cursor', instructions: '.cursor/rules/gems.mdc', frontmatter: '---\nalwaysApply: true\n---\n\n',
    agents: '.cursor/agents', agentFormat: 'markdown', extension: '.md'
  },
  {
    id: 'vscode', label: 'VS Code (GitHub Copilot)', instructions: '.github/copilot-instructions.md',
    agents: '.github/agents', agentFormat: 'markdown', extension: '.agent.md'
  },
  { id: 'windsurf', label: 'Windsurf', instructions: '.windsurf/rules/gems.md', frontmatter: '---\ntrigger: always_on\n---\n\n' },
  { id: 'none', label: 'Manual setup' }
];

const byId = new Map(assistants.map(item => [item.id, item]));

export function assistant(id) {
  return byId.get(id) ?? null;
}

/** Assistants whose local session logs GEMS can read for token usage. */
export const usageReaders = assistants.filter(item => item.usage);
