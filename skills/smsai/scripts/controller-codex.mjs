// Trusted adapter input only: native dispatch, completion, hook and MCP envelopes.
// Tool arguments alone cannot establish the session, child, role or runtime version.
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { assignmentFiles, MAX_CONTENT_BYTES } from './controller-scope.mjs';

const stageRoles = new Map(JSON.parse(readFileSync(new URL('./run-config.json', import.meta.url), 'utf8')).stages.map(stage => [stage.id, stage.role]));

const validAssignment = assignment => typeof assignment?.run === 'string' && !!assignment.run
  && typeof assignment.attempt === 'string' && !!assignment.attempt
  && typeof assignment.role === 'string' && !!assignment.role
  && stageRoles.get(assignment.stage) === assignment.role;

function bindRequest({ assignment, rootThread, dispatch, spawnCompletion, event, request }, kind) {
  const meta = request?._meta, turn = meta?.['x-codex-turn-metadata'];
  const args = request?.arguments;
  const nonempty = value => typeof value === 'string' && value.length > 0;
  const reading = kind === 'read', testing = kind === 'test';
  const validArgs = args && typeof args === 'object' && !Array.isArray(args)
    && (testing
      ? Object.keys(args).join(',') === 'job' && typeof args.job === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(args.job)
      : Object.keys(args).sort().join(',') === (reading ? 'expectedSha256,path' : 'content,expectedSha256,path')
        && nonempty(args.path) && (reading || typeof args.content === 'string'
        && Buffer.byteLength(args.content) <= MAX_CONTENT_BYTES) && nonempty(args.expectedSha256));
  if (!validAssignment(assignment)
    || !nonempty(rootThread) || !nonempty(dispatch?.child) || !nonempty(meta?.callId)
    || dispatch.session_id !== rootThread || dispatch.agent_id
    || dispatch.tool_input?.agent_type !== assignment.role
    || spawnCompletion?.sender_thread_id !== rootThread
    || !Array.isArray(spawnCompletion.receiver_thread_ids)
    || spawnCompletion.receiver_thread_ids.length !== 1
    || spawnCompletion.receiver_thread_ids[0] !== dispatch.child
    || event?.hook_event_name !== 'PreToolUse' || event.agent_type !== assignment.role
    || event.agent_id !== dispatch.child || event.session_id !== rootThread
    || event.tool_use_id !== meta.callId
    || meta.sessionId !== rootThread || meta.threadId !== dispatch.child
    || turn?.thread_id !== dispatch.child || turn.parent_thread_id !== rootThread
    || turn.session_id !== rootThread || turn.thread_source !== 'subagent'
    || turn.codex_version !== '0.175.0' || request.name !== (testing ? 'controlled_test' : reading ? 'controlled_read' : 'controlled')
    || !validArgs || !isDeepStrictEqual(args, event.tool_input)) {
    throw Error('native identity or arguments mismatch');
  }
  return { session: rootThread, agent: dispatch.child };
}

export const codexEffectBinding = input => bindRequest(input, 'write');
export const codexReadBinding = input => bindRequest(input, 'read');
export const codexTestBinding = input => bindRequest(input, 'test');

// All envelopes and process outcomes must come from protected host ingestion.
// This checks completion of one assigned stage, not QA, commit or run acceptance.
export function codexStageCompletion({ assignment, rootThread, dispatch, spawnCompletion,
  waitPre, waitPost, nativeItems, exitCode, signal, timedOut, transportErrors, effects }) {
  const child = dispatch?.child;
  const response = (() => {
    try { return typeof waitPost?.tool_response === 'string' ? JSON.parse(waitPost.tool_response) : waitPost?.tool_response; }
    catch { return undefined; }
  })();
  const waitTool = tool => ['wait_agent', 'multi_agent_v1wait_agent'].includes(tool);
  if (!validAssignment(assignment) || typeof rootThread !== 'string' || !rootThread
    || typeof child !== 'string' || !child || dispatch.session_id !== rootThread || dispatch.agent_id
    || dispatch.tool_input?.agent_type !== assignment.role
    || dispatch.hook_event_name !== 'PostToolUse' || dispatch.tool_name !== 'spawn_agent'
    || spawnCompletion?.type !== 'collab_tool_call' || spawnCompletion.tool !== 'spawn_agent' || spawnCompletion.status !== 'completed'
    || spawnCompletion?.sender_thread_id !== rootThread
    || !isDeepStrictEqual(spawnCompletion.receiver_thread_ids, [child])
    || waitPre?.hook_event_name !== 'PreToolUse' || waitPost?.hook_event_name !== 'PostToolUse'
    || !waitTool(waitPre.tool_name) || waitPre.tool_name !== waitPost.tool_name
    || waitPre.session_id !== rootThread || waitPost.session_id !== rootThread
    || waitPre.agent_id || waitPost.agent_id
    || typeof waitPre.tool_use_id !== 'string' || !waitPre.tool_use_id
    || waitPre.tool_use_id !== waitPost.tool_use_id
    || typeof waitPre.turn_id !== 'string' || !waitPre.turn_id || waitPre.turn_id !== waitPost.turn_id
    || !isDeepStrictEqual(waitPre.tool_input, waitPost.tool_input)
    || !isDeepStrictEqual(waitPre.tool_input?.targets, [child])
    || response?.timed_out !== false || !isDeepStrictEqual(Object.keys(response.status ?? {}), [child])
    || typeof response.status?.[child]?.completed !== 'string'
    || !Array.isArray(nativeItems) || !nativeItems.some(item => item?.type === 'collab_tool_call'
      && item.tool === 'wait' && item.status === 'completed' && item.sender_thread_id === rootThread
      && isDeepStrictEqual(Object.keys(item.agents_states ?? {}), [child])
      && item.agents_states[child]?.status === 'completed')
    || exitCode !== 0 || signal !== null || timedOut !== false
    || !Array.isArray(transportErrors) || transportErrors.length !== 0) {
    throw Error('native stage completion missing, failed or mismatched');
  }
  const rows = effects?.effects;
  let files;
  try { files = assignmentFiles(assignment); } catch { throw Error('controller effects incomplete'); }
  if (!Array.isArray(rows) || rows.length < files.length + 1
    || new Set(rows.map(row => row.call)).size !== rows.length
    || rows.some(row => typeof row.call !== 'string' || !row.call)
    || !isDeepStrictEqual([...new Set(rows.map(row => row.path))].sort(), [...files.map(file => file.path), assignment.inboxPath].sort())
    || rows.filter(row => row.path === assignment.inboxPath).length !== 1
    || rows.some(row => row.agent !== child || row.completion !== 'acknowledged' || row.nativeCompletion !== 'acknowledged')
    || typeof effects.ready !== 'function' || effects.ready() !== true) {
    throw Error('controller effects incomplete');
  }
  return { session: rootThread, agent: child };
}
