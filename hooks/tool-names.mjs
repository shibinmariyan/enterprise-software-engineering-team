// Host-internal operations already admitted by the bridge. These do not authorize file or shell effects.
// Keep the canonical hook and bridge in agreement when adding a supported host tool.
export const SAFE = {
  codex: new Set(['update_plan', 'view_image', 'list_agents', 'close_agent']),
  copilot: new Set(['report_intent', 'update_todo', 'TodoWrite', 'ask_user', 'AskUserQuestion', 'read_agent', 'list_agents', 'read_bash', 'list_bash', 'stop_bash', 'skill', 'Skill', 'task_complete']),
  opencode: new Set(['todowrite', 'todoread', 'skill', 'question']),
};

export const INTERNAL_TOOLS = new Set([
  'TodoWrite', 'AskUserQuestion', 'Skill', 'AgentWait', 'TaskOutput',
  ...Object.values(SAFE).flatMap((names) => [...names]),
]);
