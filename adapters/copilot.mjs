// GitHub Copilot hooks (Copilot CLI 1.0.124 and VS Code agent mode, which share the Copilot harness).
// Hooks are registered under Claude Code event names, so the host sends snake_case payloads with Claude tool
// names (Bash, Read, Write, Edit, Grep, Glob, Agent). Captured live: Agent input carries `agent_type`, never a
// model; a subagent's calls carry `agent_type` with the bare agent name; Edit may carry a raw apply_patch string.
import path from 'node:path';
import { patchEvents } from './patch.mjs';

export const ROLES = ['griot', 'vision', 'friday', 'herbie', 'jocasta', 'karen', 'edith', 'dum-e'];
const EVENTS = { preToolUse: 'PreToolUse', postToolUse: 'PostToolUse', postToolUseFailure: 'PostToolUseFailure' };
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = (message) => { throw new Error(`Copilot adapter: ${message}`); };
const text = (value, label) => {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) fail(`missing or invalid ${label}`);
  return value;
};
const pick = (o, ...keys) => keys.map((k) => o[k]).find((v) => v !== undefined);

/** A bare native agent name becomes the pack's namespaced role; jarvis is the orchestrator itself. */
export function roleOf(name, pack = 'smsai') {
  if (name === undefined || name === null || name === '') return undefined;
  const bare = String(name).replace(/^smsai:/, '');
  if (bare === 'jarvis') return undefined;
  return ROLES.includes(bare) ? `${pack}:${bare}` : String(name);
}

function file(args) { return text(pick(args, 'file_path', 'path', 'filePath'), 'path'); }

/** Returns one or more canonical events; unsupported shapes of a mutating tool throw. */
export function normalizeEvents(event, { pack = 'smsai' } = {}) {
  if (!object(event)) fail('expected an event object');
  const name = pick(event, 'hook_event_name', 'event');
  const phase = EVENTS[name] || name;
  if (!['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].includes(phase)) fail(`unsupported event ${name}`);
  const cwd = text(event.cwd, 'cwd');
  if (!path.isAbsolute(cwd)) fail('absolute cwd required');
  const base = { hook_event_name: phase, cwd, session_id: text(pick(event, 'session_id', 'sessionId'), 'session id') };
  const callId = pick(event, 'tool_use_id', 'toolUseId');
  if (callId !== undefined) base.tool_use_id = text(callId, 'tool use id');
  const agentType = roleOf(pick(event, 'agent_type', 'agentType'), pack);
  if (agentType !== undefined) {
    base.agent_type = agentType;
    base.agent_id = text(pick(event, 'agent_id', 'agentId'), 'agent id');
  }
  const tool = text(pick(event, 'tool_name', 'toolName'), 'tool name');
  let args = pick(event, 'tool_input', 'toolArgs');
  if (phase === 'PostToolUse') base.tool_response = pick(event, 'tool_response', 'tool_result', 'toolResult') ?? null;
  const one = (tool_name, tool_input) => [{ ...base, tool_name, tool_input }];
  switch (tool) {
    case 'Bash': case 'bash':
      if (!object(args)) fail('expected object input');
      if (Object.keys(args).some((key) => !['command', 'description', 'timeout', 'timeout_ms', 'yield_time_ms', 'max_output_tokens', 'workdir', 'sandbox_permissions', 'justification', 'prefix_rule', 'login', 'shell', 'tty', 'dangerouslyDisableSandbox', 'run_in_background'].includes(key))) fail('unsupported shell arguments');
      if (args.workdir !== undefined && path.resolve(cwd, args.workdir) !== cwd) fail('alternate shell workdir is not governed');
      if (args.sandbox_permissions !== undefined && args.sandbox_permissions !== 'use_default') fail('sandbox escalation is not governed');
      return one('Bash', { ...args, command: text(args.command, 'command') });
    case 'write_bash':
      // The receiving process may interpret input as data or executable code.
      // Native process IDs alone do not bind it to an approved scope.
      fail('interactive process input requires a governed process binding');
      break;
    case 'web_fetch': case 'WebFetch':
      return one('WebFetch', object(args) ? { ...args } : {});
    case 'web_search': case 'WebSearch':
      return one('WebSearch', object(args) ? { ...args } : {});
    case 'Read': case 'view':
      if (!object(args)) fail('expected object input');
      return one('Read', { file_path: file(args) });
    case 'Write': case 'create':
      if (!object(args)) fail('expected object input');
      return one('Write', { file_path: file(args), content: String(pick(args, 'content', 'file_text') ?? '') });
    case 'Edit': case 'edit': case 'str_replace_editor': case 'apply_patch':
      if (typeof args === 'string') return patchEvents(args, 'Copilot adapter').map((e) => ({ ...base, ...e }));
      if (object(args) && typeof args.command === 'string' && args.command.startsWith('*** Begin Patch')) {
        if (Object.keys(args).some((key) => key !== 'command')) fail('unsupported patch arguments');
        return patchEvents(args.command, 'Copilot adapter').map((e) => ({ ...base, ...e }));
      }
      if (!object(args)) fail('expected object input');
      if (args.command === 'view') return one('Read', { file_path: file(args) });
      if (args.command === 'create') return one('Write', { file_path: file(args), content: String(pick(args, 'file_text', 'content') ?? '') });
      return one('Edit', { file_path: file(args), old_string: String(pick(args, 'old_str', 'old_string') ?? ''), new_string: String(pick(args, 'new_str', 'new_string') ?? '') });
    case 'Agent': case 'task': {
      if (!object(args)) fail('expected object input');
      const target = text(pick(args, 'agent_type', 'subagent_type', 'name'), 'agent_type');
      return one('Agent', {
        subagent_type: roleOf(target, pack) ?? target,
        prompt: String(args.prompt ?? ''),
        ...(args.model === undefined ? {} : { model: String(args.model) }),
      });
    }
    case 'Grep': case 'Glob': case 'grep': case 'glob':
      return one(tool[0].toUpperCase() + tool.slice(1).toLowerCase(), object(args) ? { ...args } : {});
    default:
      // Any other name (powershell, MCP tools named <server>-<tool>, host-internal tools) keeps its name; the bridge
      // lets through only the host's read-only internal tools for a role or during a run (see SAFE in bridge.mjs).
      return one(tool, object(args) ? { ...args } : { value: args });
  }
}

/** Copilot harness response. `{}` leaves native permissions in control; it never auto-approves. */
export function renderDecision(decision) {
  const value = decision?.decision ?? 'pass';
  if (value === 'pass' || value === 'allow') return {};
  if (!['deny', 'ask'].includes(value)) fail('unsupported policy decision');
  // Unattended sessions deny an ask anyway; say why so the user can approve through the runner.
  return { permissionDecision: 'deny', permissionDecisionReason: value === 'ask' ? `Approval required outside this tool call; approve through the runner and retry. ${decision.reason || ''}`.trim() : String(decision.reason || 'Policy denied this call.') };
}

/** One hook file serves Copilot CLI and VS Code. A timeout lets the call run, so the limit is generous. */
export function renderHooks({ command }) {
  text(command, 'hook command');
  const hook = (event) => [{ type: 'command', command: `${command} --event ${event}`, timeoutSec: 120 }];
  return { version: 1, hooks: { PreToolUse: hook('PreToolUse'), PostToolUse: hook('PostToolUse'), PostToolUseFailure: hook('PostToolUseFailure') } };
}

/** Native agent profiles. `model` pins the host model a role runs on, because Copilot's task call carries none. */
export function renderAgent({ id, description, body, model, tools, preamble = '' }) {
  const lines = ['---', `name: ${id}`, `description: ${JSON.stringify(description)}`, `tools: ${JSON.stringify(tools)}`];
  if (model) lines.push(`model: ${JSON.stringify(model)}`);
  lines.push('---', '');
  return `${lines.join('\n')}\n${preamble}${body}`;
}
