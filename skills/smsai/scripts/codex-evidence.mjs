// Native Codex lifecycle evidence. Only the host hook writes this external record.
// Its authority depends on the host keeping this directory outside agent writes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from './protect.mjs';

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const response = (value) => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; } };

/** Retain policy-approved native events without prompts, commands or reply contents. */
export function recordCodexEvidence(project, pack, run, events, phase, {stateRoot} = {}) {
  if(stateRoot!==undefined&&(typeof stateRoot!=='string'||!path.isAbsolute(stateRoot)||fs.realpathSync(stateRoot)!==stateRoot))throw Error('canonical native evidence root required');
  const dir = stateDir(project, pack, run, stateRoot), pin = path.join(dir, 'native-host.json');
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${pin}.${process.pid}.${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ version: 1, host: 'codex' }), { flag: 'wx' });
    try { fs.linkSync(temp, pin); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally { fs.rmSync(temp, { force: true }); }
  const host = JSON.parse(fs.readFileSync(pin, 'utf8'));
  if (host.version !== 1 || host.host !== 'codex') throw new Error('conflicting native host evidence');
  const config = JSON.parse(fs.readFileSync(new URL('./run-config.json', import.meta.url), 'utf8'));
  const state = JSON.parse(fs.readFileSync(path.join(project, '.agent-team/runs', pack, run, 'run.json'), 'utf8'));
  for (const event of events) {
    const role = event.agent_type?.replace(/^(smsai|enterprise-software-engineering-team):/, '');
    const requestedRole = event.tool_input?.subagent_type?.replace(/^(smsai|enterprise-software-engineering-team):/, '');
    const candidates = config.stages.filter((stage) => stage.role === (requestedRole || role) && state.stages[stage.id]?.status === 'running');
    const base = { phase, session: event.session_id, call: event.tool_use_id, tool: event.tool_name,
      ...(role ? { role, agent: event.agent_id } : {}),
      input: digest(JSON.stringify(event.tool_input)),
      attempts: candidates.map((stage) => ({ stage: stage.id, attempt: state.stages[stage.id].spans?.at(-1)?.id })) };
    let detail;
    if (event.tool_name === 'Agent' && !role && requestedRole) {
      const result = response(event.tool_response);
      detail = { requestedRole, ...(phase === 'post' && id(result?.agent_id) ? { dispatchedAgent: result.agent_id } : {}) };
    } else if (event.tool_name === 'AgentWait' && !role) {
      const result = response(event.tool_response);
      detail = { targets: event.tool_input.targets,
        completed: phase === 'post' && result?.timed_out === false && result.status && typeof result.status === 'object'
          ? Object.entries(result.status).filter(([agent, status]) => event.tool_input.targets.includes(agent) && typeof status?.completed === 'string').map(([agent]) => agent) : [] };
    } else if (event.tool_name === 'Write' && role) {
      const file = path.resolve(project, event.tool_input.file_path);
      const stage = candidates.find((stage) => file === path.join(project, '.agent-team/runs', pack, run, 'inbox', `${stage.id}.json`));
      if (!stage || typeof event.tool_input.content !== 'string') continue;
      const content = digest(event.tool_input.content);
      detail = { handoffStage: stage.id, content,
        ...(phase === 'post' ? { written: fs.lstatSync(file).isFile() && digest(fs.readFileSync(file)) === content } : {}) };
    } else continue;
    if (!id(base.session) || !id(base.call) || (role && !id(base.agent))) throw new Error('invalid native evidence identity');
    // O_APPEND retains concurrent records without a read/modify/write race.
    fs.appendFileSync(path.join(dir, 'codex-events.jsonl'), JSON.stringify({ ...base, ...detail }) + '\n');
  }
}

/** A fresh dispatch, handoff and completed wait must agree for this exact attempt. */
export function codexStageProblems(project, pack, run, stage, span, handoff, expectedHost) {
  const dir = stateDir(project, pack, run), pin = path.join(dir, 'native-host.json');
  if (expectedHost === undefined && !fs.existsSync(pin) && !fs.existsSync(path.join(dir, 'codex-events.jsonl'))) return []; // Legacy/unpinned runs retain their existing checks; no parity claim.
  try {
    if (expectedHost !== undefined && expectedHost !== 'codex') throw new Error('invalid pinned native host');
    const host = JSON.parse(fs.readFileSync(pin, 'utf8'));
    if (host.version !== 1 || host.host !== 'codex') throw new Error('invalid native host record');
    const events = fs.readFileSync(path.join(dir, 'codex-events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    const pairs = (post) => events.filter((pre, index) => index < events.indexOf(post) && pre.phase === 'pre' && pre.session === post.session && pre.call === post.call && pre.tool === post.tool && pre.input === post.input && pre.agent === post.agent);
    const forAttempt = (event) => event.attempts?.some((a) => a.stage === stage.id && a.attempt === span?.id);
    const dispatches = events.filter((e) => e.phase === 'post' && e.tool === 'Agent' && e.requestedRole === stage.role && id(e.dispatchedAgent) && forAttempt(e) && pairs(e).length === 1 && pairs(e).every(forAttempt));
    const matches = dispatches.filter((dispatch) => {
      // Reusing an agent id for multiple assignments is ambiguous, even across attempts.
      if (events.filter((e) => e.phase === 'post' && e.tool === 'Agent' && e.dispatchedAgent === dispatch.dispatchedAgent).length !== 1) return false;
      const writes = events.filter((e, index) => index > events.indexOf(dispatch) && e.phase === 'post' && e.tool === 'Write' && e.session === dispatch.session && e.agent === dispatch.dispatchedAgent && e.role === stage.role && e.handoffStage === stage.id && e.content === handoff && e.written === true && forAttempt(e) && pairs(e).length === 1 && pairs(e).every((pre) => forAttempt(pre) && pre.content === handoff));
      return writes.some((write) => events.some((e, index) => index > events.indexOf(write) && e.phase === 'post' && e.tool === 'AgentWait' && e.session === dispatch.session && e.completed?.includes(dispatch.dispatchedAgent) && pairs(e).length === 1));
    });
    return matches.length === 1 ? [] : [`stage ${stage.id} lacks a unique native Codex dispatch, authored handoff and completed wait for attempt ${span?.id}; finish that agent and its handoff, or rerun the stage`];
  } catch (error) { return [`stage ${stage.id}: native Codex evidence is unavailable or damaged (${error.code || error.message})`]; }
}
