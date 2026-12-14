// OpenCode 1.18.34 legacy plugin API. No host SDK dependency or model calls.
import path from 'node:path';
import { patchEvents } from './patch.mjs';
import { ROLES } from './copilot.mjs';

export const HOST_VERSION = '1.18.34';
const PHASES = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);
const MUTABLE = new Set(['Bash', 'Write', 'Edit']);
const fail = (message) => { throw new Error(`OpenCode adapter: ${message}`); };
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, name, empty = false) => {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.includes('\0')) fail(`invalid ${name}`);
  return value;
};
const id = (value, name) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) fail(`invalid ${name}`);
  return value;
};
const roleName = (value) => id(value, 'agent');
const team = (pack, name) => (ROLES.includes(name) ? `${pack}:${name}` : undefined);

/** Translate explicit native schemas; all identity fields come from host metadata, never args. */
export function normalizeEvent(event) {
  if (!record(event) || !record(event.args)) fail('invalid event or tool arguments');
  const phase = event.hook_event_name ?? 'PreToolUse';
  if (!PHASES.has(phase)) fail('unsupported hook event');
  const pack = id(event.pack ?? 'smsai', 'pack');
  const agent = roleName(event.agent);
  const cwd = text(event.cwd, 'cwd');
  if (!path.isAbsolute(cwd)) fail('cwd must be absolute');
  const args = event.args;
  const str = (key, empty = false) => text(args[key], key, empty);
  const only = (keys) => {
    if (Object.keys(args).some((key) => !keys.includes(key))) fail(`unsupported ${event.tool} argument`);
  };
  let tool_name, tool_input;
  switch (event.tool) {
    case 'read':
      only(['filePath', 'offset', 'limit']);
      tool_name = 'Read'; tool_input = { file_path: str('filePath') };
      for (const key of ['offset', 'limit']) if (args[key] !== undefined) {
        if (!Number.isSafeInteger(args[key]) || args[key] < 0) fail(`invalid ${key}`);
        tool_input[key] = args[key];
      }
      break;
    case 'glob': case 'grep':
      only(event.tool === 'glob' ? ['pattern', 'path'] : ['pattern', 'path', 'include']);
      tool_name = event.tool === 'glob' ? 'Glob' : 'Grep';
      tool_input = { pattern: str('pattern'), path: args.path === undefined ? cwd : str('path') };
      if (args.include !== undefined) tool_input.glob = str('include');
      break;
    case 'write':
      only(['filePath', 'content']);
      tool_name = 'Write'; tool_input = { file_path: str('filePath'), content: str('content', true) };
      break;
    case 'edit':
      only(['filePath', 'oldString', 'newString', 'replaceAll']);
      tool_name = 'Edit';
      tool_input = { file_path: str('filePath'), old_string: str('oldString', true), new_string: str('newString', true) };
      if (args.replaceAll !== undefined) {
        if (typeof args.replaceAll !== 'boolean') fail('invalid replaceAll');
        tool_input.replace_all = args.replaceAll;
      }
      break;
    case 'bash':
      only(['command', 'description', 'timeout', 'workdir']);
      if (args.workdir !== undefined && path.resolve(cwd, str('workdir')) !== path.resolve(cwd)) fail('alternate shell workdir unsupported');
      tool_name = 'Bash'; tool_input = { command: str('command') };
      if (args.description !== undefined) tool_input.description = str('description', true);
      if (args.timeout !== undefined) {
        if (!Number.isSafeInteger(args.timeout) || args.timeout <= 0) fail('invalid timeout');
        tool_input.timeout = args.timeout;
      }
      break;
    case 'task':
      only(['description', 'prompt', 'subagent_type', 'task_id', 'command', 'background']);
      // Background dispatch/resume needs runner-owned assignment and lifecycle handling.
      if (args.background === true || args.task_id !== undefined) fail('background or resumed task dispatch unsupported');
      if (args.background !== undefined && args.background !== false) fail('invalid background');
      tool_name = 'Agent';
      tool_input = { description: str('description'), prompt: str('prompt'), subagent_type: team(pack, roleName(args.subagent_type)) ?? args.subagent_type };
      if (args.command !== undefined) tool_input.command = str('command');
      break;
    case 'list':
      tool_name = 'Read'; tool_input = { file_path: args.path === undefined ? cwd : str('path') };
      break;
    case 'webfetch': case 'websearch':
      tool_name = event.tool === 'webfetch' ? 'WebFetch' : 'WebSearch'; tool_input = { ...args };
      break;
    case 'multiedit':
      tool_name = 'Edit'; tool_input = { file_path: str('filePath'), old_string: '', new_string: '' };
      break;
    case 'patch': case 'apply_patch':
      fail('patch tools need normalizeEvents');
      break;
    default:
      // Tools the pack does not govern (todowrite, webfetch, skill, MCP tools) keep their name; the policy decides.
      tool_name = String(event.tool); tool_input = { ...args };
  }
  return {
    hook_event_name: phase, cwd, session_id: id(event.sessionID, 'sessionID'),
    ...(team(pack, agent) ? { agent_id: id(event.sessionID, 'sessionID'), agent_type: team(pack, agent) } : {}),
    tool_use_id: id(event.callID, 'callID'), tool_name, tool_input,
  };
}

/** Like normalizeEvent; a patch becomes one canonical event per file it touches. */
export function normalizeEvents(event) {
  if (!['patch', 'apply_patch'].includes(event?.tool)) return [normalizeEvent(event)];
  const patch = event.args?.patchText ?? event.args?.patch ?? event.args?.input;
  const base = normalizeEvent({ ...event, tool: 'bash', args: { command: 'true' } });
  return patchEvents(patch, 'OpenCode adapter').map((file) => ({ ...base, ...file }));
}

/** Generate legacy native agent configuration from already-loaded source prompts. */
export function generateAgentConfig({ orchestrator, roles, completionMode = 'success-only' }) {
  if (!Array.isArray(roles) || !roles.length) fail('roles are required');
  if (!['success-only', 'tool-events'].includes(completionMode)) fail('invalid completionMode');
  const agent = Object.fromEntries(['build', 'plan', 'general', 'explore', 'compaction', 'title', 'summary'].map((name) => [name, { disable: true }]));
  const seen = new Set();
  for (const source of [{ ...orchestrator, id: 'jarvis' }, ...roles]) {
    const name = roleName(source.id);
    if (seen.has(name) || Object.hasOwn(agent, name)) fail('duplicate or reserved role');
    seen.add(name);
    const permission = { '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow' };
    if (completionMode === 'tool-events') Object.assign(permission, { bash: 'allow', edit: 'allow', write: 'allow' });
    if (name === 'jarvis') permission.task = Object.fromEntries([['*', 'deny'], ...roles.map((r) => [roleName(r.id), 'allow'])]);
    agent[name] = {
      description: source.description ?? `SMSAI ${name}`, mode: name === 'jarvis' ? 'primary' : 'subagent',
      prompt: text(source.prompt, `${name} prompt`), permission,
      ...(source.model === undefined ? {} : { model: text(source.model, 'model') }),
    };
  }
  return { default_agent: 'jarvis', permission: { '*': 'deny' }, agent };
}

/**
 * Return an OpenCode Plugin. evaluate must bind candidate identity to runner-owned
 * run/stage/attempt/revision before policy evaluation. Native permission asks are
 * never approval receipts. Mandatory plugin activation is a launcher's duty.
 */
export function createPlugin({ evaluate, roles, pack = 'smsai', completionMode = 'success-only', onReady } = {}) {
  if (typeof evaluate !== 'function') fail('evaluate callback is required');
  if (!Array.isArray(roles) || !roles.length) fail('roles are required');
  if (!['success-only', 'tool-events'].includes(completionMode)) fail('invalid completionMode');
  const known = new Set(['jarvis', ...roles.map((r) => roleName(typeof r === 'string' ? r : r.id))]);
  return async ({ client, directory }) => {
    if (!client?.session?.messages || !client?.session?.get) fail('legacy session SDK unavailable');
    if (!path.isAbsolute(text(directory, 'directory'))) fail('directory must be absolute');
    const pending = new Map();
    let poisoned = false;
    const key = (sessionID, callID) => JSON.stringify([sessionID, callID]);
    const checked = async (event, metadata) => {
      const result = await evaluate(event, metadata);
      if (!result || !['pass', 'allow'].includes(result.decision)) fail(result?.reason || 'policy did not explicitly allow the call');
    };
    const finish = async (entry, phase) => {
      try {
        await checked({ ...entry.event, hook_event_name: phase }, entry.metadata);
        pending.delete(key(entry.metadata.sessionID, entry.metadata.callID));
      } catch (error) { poisoned = true; throw error; }
    };
    const hooks = {
      'tool.execute.before': async (input, output) => {
        if (poisoned) fail('completion failed; restart requires runner reconciliation');
        const sessionID = id(input.sessionID, 'sessionID'), callID = id(input.callID, 'callID');
        const callKey = key(sessionID, callID);
        if (pending.has(callKey)) fail('duplicate pending call');
        pending.set(callKey, { provisional: true });
        try {
          // Fetch afresh on every call, including resumed sessions; no chat-event cache.
          const [sessionResult, messagesResult] = await Promise.all([
            client.session.get({ path: { id: sessionID }, throwOnError: true }),
            client.session.messages({ path: { id: sessionID }, throwOnError: true }),
          ]);
          if (sessionResult.error || messagesResult.error || sessionResult.data?.id !== sessionID || !Array.isArray(messagesResult.data)) fail('authoritative session metadata unavailable');
          const matches = messagesResult.data.flatMap((message) => (message.parts ?? [])
            .filter((part) => part.type === 'tool' && part.callID === callID)
            .map((part) => ({ info: message.info, part })));
          if (matches.length !== 1) fail('missing or ambiguous host tool call');
          const { info, part } = matches[0];
          if (info?.role !== 'assistant' || info.sessionID !== sessionID || part.sessionID !== sessionID || part.messageID !== info.id || part.tool !== input.tool || !['pending', 'running'].includes(part.state?.status)) fail('host tool identity mismatch');
          const agent = roleName(info.agent);
          // A team role runs only as a subagent and jarvis only as the primary session; the user's own agents are not the team's.
          const parent = sessionResult.data.parentID;
          if (known.has(agent) && (agent === 'jarvis' ? Boolean(parent) : !parent)) fail('host parent/agent mismatch');
          const args = structuredClone(output.args);
          const events = normalizeEvents({ ...input, args, agent, pack, cwd: directory });
          const event = events.length === 1 ? events[0] : { ...events[0], batch: events };
          if (events.some((e) => MUTABLE.has(e.tool_name)) && completionMode !== 'tool-events') fail('mutable tool requires verified completion event delivery');
          const metadata = { host: 'opencode', hostVersion: HOST_VERSION, sessionID, callID, messageID: id(info.id, 'messageID'), agent, parentID: sessionResult.data.parentID ?? null };
          // Replace the provisional reservation with the checked host event before policy evaluation.
          const entry = { event, metadata, tool: input.tool };
          pending.set(callKey, entry);
          await checked(structuredClone(event), structuredClone(metadata));
        } catch (error) { pending.delete(callKey); throw error; }
      },
      'tool.execute.after': async (input) => {
        const entry = pending.get(key(input.sessionID, input.callID));
        if (!entry || entry.provisional || entry.tool !== input.tool) { poisoned = true; fail('unmatched tool completion'); }
        await finish(entry, 'PostToolUse');
      },
      event: async ({ event }) => {
        if (event?.type !== 'message.part.updated') return;
        const part = event.properties?.part;
        if (part?.type !== 'tool' || part.state?.status !== 'error') return;
        const entry = pending.get(key(part.sessionID, part.callID));
        if (!entry) return;
        if (entry.provisional) { poisoned = true; fail('completion before authorization'); }
        if (entry.tool !== part.tool || entry.metadata.messageID !== part.messageID) { poisoned = true; fail('failure identity mismatch'); }
        await finish(entry, 'PostToolUseFailure');
      },
    };
    if (onReady !== undefined) {
      if (typeof onReady !== 'function') fail('invalid onReady callback');
      await onReady({ host: 'opencode', hostVersion: HOST_VERSION, directory, completionMode });
    }
    return hooks;
  };
}
