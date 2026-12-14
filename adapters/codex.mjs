// Codex 0.175.0 native hook translation and inspectable role configuration.
// Identity is host-reported candidate metadata; the shared bridge must bind it before policy evaluation.
import path from 'node:path';
import { patchEvents } from './patch.mjs';
import { roleOf } from './copilot.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.length > 0 && !/[\x00-\x1f\x7f]/.test(value);
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const role = (value) => typeof value === 'string' && /^(?:smsai:)?[a-z][a-z0-9-]{0,63}$/.test(value);
const reject = (message) => { throw new Error(`Codex adapter: ${message}`); };

/** Like normalizeEvent, but a multi-file patch becomes one canonical event per path, all sharing the call's identity. */
export function normalizeEvents(event) {
  if (event?.tool_name !== 'apply_patch' || !object(event.tool_input) || typeof event.tool_input.command !== 'string') return [normalizeEvent(event)];
  if (Object.keys(event.tool_input).some((key) => key !== 'command')) reject('unsupported patch arguments');
  const files = patchEvents(event.tool_input.command, 'Codex adapter');
  return files.map((file) => ({ ...normalizeEvent({ ...event, tool_name: 'Bash', tool_input: { command: 'true' } }), ...file }));
}

/** Translate a native tool hook to the shared policy contract; unsupported inputs throw. */
export function normalizeEvent(event) {
  if (!object(event)) reject('event must be an object');
  if (!['PreToolUse', 'PostToolUse'].includes(event.hook_event_name)) reject('unsupported hook event');
  if (!id(event.session_id) || !id(event.tool_use_id)) reject('missing or invalid host session/tool identity');
  if (!text(event.cwd) || !path.isAbsolute(event.cwd)) reject('absolute host cwd required');
  const hasAgent = event.agent_id !== undefined && event.agent_id !== null;
  const hasRole = event.agent_type !== undefined && event.agent_type !== null;
  if (hasAgent !== hasRole || (hasAgent && (!id(event.agent_id) || !role(event.agent_type)))) reject('ambiguous host agent identity');
  if (hasAgent && event.agent_type.replace(/^smsai:/, '') === 'jarvis') reject('child cannot claim the primary orchestrator role');
  if (event.tool_target_is_remote !== undefined && event.tool_target_is_remote !== false) reject('remote or unknown execution target');
  if (!object(event.tool_input)) reject('tool_input must be an object');
  const args = event.tool_input;
  let translated;
  switch (event.tool_name) {
    case 'Bash':
      if (typeof args.command !== 'string' || !args.command.trim() || args.command.includes('\0')) reject('shell command required');
      if (Object.keys(args).some((key) => !['command', 'description', 'timeout', 'timeout_ms', 'yield_time_ms', 'max_output_tokens', 'workdir', 'sandbox_permissions', 'justification', 'prefix_rule', 'login', 'shell', 'tty', 'dangerouslyDisableSandbox', 'run_in_background'].includes(key))) reject('unsupported shell arguments');
      if (args.workdir !== undefined && path.resolve(event.cwd, args.workdir) !== event.cwd) reject('alternate shell workdir is not governed');
      if (args.sandbox_permissions !== undefined && args.sandbox_permissions !== 'use_default') reject('sandbox escalation is not governed');
      translated = { tool_name: 'Bash', tool_input: { ...args, command: args.command } };
      break;
    case 'write_stdin':
      // Input is interpreted by an existing process, not necessarily a shell.
      // The hook has no verified binding to that process or its approved scope.
      reject('interactive process input requires a governed process binding');
      break;
    case 'web_search': case 'WebSearch':
      translated = { tool_name: 'WebSearch', tool_input: { ...args } };
      break;
    case 'apply_patch': {
      if (Object.keys(args).some((key) => key !== 'command')) reject('unsupported patch arguments');
      const files = patchEvents(args.command, 'Codex adapter');
      if (files.length !== 1) reject('multi-file patch: use normalizeEvents');
      translated = files[0];
      break;
    }
    case 'spawn_agent': {
      if (!role(args.agent_type) || typeof args.message !== 'string' || !args.message.trim()) reject('explicit dispatch role and message required');
      if (Object.keys(args).some((key) => !['agent_type', 'message', 'fork_context', 'model', 'reasoning_effort'].includes(key))) reject('unsupported dispatch arguments');
      if (args.fork_context !== undefined && typeof args.fork_context !== 'boolean') reject('invalid fork_context');
      translated = { tool_name: 'Agent', tool_input: {
        subagent_type: args.agent_type.startsWith('smsai:') ? args.agent_type : `smsai:${args.agent_type}`,
        prompt: args.message,
        ...(args.model === undefined ? {} : { model: args.model }),
      } };
      break;
    }
    case 'wait_agent':
    case 'multi_agent_v1wait_agent':
      if (!Array.isArray(args.targets) || !args.targets.length || !args.targets.every(id)
        || Object.keys(args).some((key) => !['targets', 'timeout_ms'].includes(key))
        || (args.timeout_ms !== undefined && (!Number.isSafeInteger(args.timeout_ms) || args.timeout_ms < 0))) reject('invalid agent wait');
      translated = { tool_name: 'AgentWait', tool_input: { targets: [...args.targets], ...(args.timeout_ms === undefined ? {} : { timeout_ms: args.timeout_ms }) } };
      break;
    default:
      // Tools the pack does not govern (update_plan, view_image, mcp__*) keep their name; the policy decides MCP
      // tools as network and passes the rest.
      if (!text(event.tool_name)) reject('missing tool name');
      translated = { tool_name: event.tool_name, tool_input: { ...args } };
  }
  return {
    hook_event_name: event.hook_event_name, session_id: event.session_id,
    tool_use_id: event.tool_use_id, cwd: event.cwd,
    ...(hasAgent && roleOf(event.agent_type) !== undefined ? { agent_id: event.agent_id, agent_type: roleOf(event.agent_type) } : {}),
    ...translated,
    ...(event.hook_event_name === 'PostToolUse' ? { tool_response: event.tool_response } : {}),
  };
}

/** A gated call must be denied: Codex 0.175.0 parses `ask` but continues execution. */
export function renderDecision(decision, event) {
  const value = decision?.hookSpecificOutput?.permissionDecision ?? decision?.decision ?? 'pass';
  const reason = decision?.hookSpecificOutput?.permissionDecisionReason ?? decision?.reason ?? '';
  if (!['pass', 'allow', 'ask', 'deny'].includes(value)) reject('unsupported policy decision');
  if (!['PreToolUse', 'PostToolUse'].includes(event?.hook_event_name)) reject('unsupported decision event');
  if (value === 'pass' || value === 'allow') return {};
  const message = value === 'ask' ? `Approval required outside this Codex tool call; approve through the runner and retry. ${reason}`.trim() : String(reason || 'Policy denied this call.');
  if (event.hook_event_name === 'PostToolUse') return { decision: 'block', reason: message };
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: message } };
}

/** Returns relative filenames and contents only. Installation/managed protection belongs to the caller. */
export function renderAgents({ roles, hookCommand }) {
  if (!Array.isArray(roles) || !roles.length || !text(hookCommand)) reject('roles and bridge hookCommand required');
  const files = {}, declarations = [], seen = new Set();
  const reserved = new Set(['max_threads', 'max_depth', 'job_max_runtime_seconds']);
  for (const item of roles) {
    if (!object(item) || !/^[a-z][a-z0-9-]{0,63}$/.test(item.name || '') || reserved.has(item.name) || seen.has(item.name)) reject('invalid or duplicate role name');
    if (!text(item.description) || typeof item.instructions !== 'string' || !item.instructions.trim()) reject('role description and instructions required');
    seen.add(item.name);
    files[`agents/${item.name}.toml`] = `developer_instructions = ${JSON.stringify(item.instructions)}\n`;
    declarations.push(`[agents.${JSON.stringify(item.name)}]\ndescription = ${JSON.stringify(item.description)}\nconfig_file = ${JSON.stringify(`agents/${item.name}.toml`)}\n`);
  }
  const hooks = ['PreToolUse', 'PostToolUse'].map((event) => `[[hooks.${event}]]\nmatcher = "*"\n[[hooks.${event}.hooks]]\ntype = "command"\ncommand = ${JSON.stringify(hookCommand)}\n`).join('\n');
  files['config.toml'] = `${declarations.join('\n')}\n${hooks}`;
  // Standalone hook config is useful for an administrator-controlled managed hook directory.
  files['hooks.json'] = `${JSON.stringify({ hooks: Object.fromEntries(['PreToolUse', 'PostToolUse'].map((event) => [event, [{ matcher: '*', hooks: [{ type: 'command', command: hookCommand }] }]])) }, null, 2)}\n`;
  return files;
}
