#!/usr/bin/env node
// Connects a host's tool hook to this pack's policy hook. The host sends its own event on standard input; the
// host's adapter turns it into the Claude Code shape that policy.mjs reads, policy.mjs decides each canonical
// event unchanged, and the adapter renders the combined decision in the host's own response format.
// Usage: node bridge.mjs --host <codex|copilot> [--event <name>]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mark, readActive, verify } from './protect.mjs';
import { recordCodexEvidence } from '../skills/smsai/scripts/codex-evidence.mjs';
import { SAFE } from './tool-names.mjs';
export { SAFE } from './tool-names.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
export const TIERS = ['fable', 'opus', 'sonnet', 'haiku'];
const ADAPTERS = { codex: '../adapters/codex.mjs', copilot: '../adapters/copilot.mjs', opencode: '../adapters/opencode.mjs' };
const RANK = { pass: 0, ask: 1, deny: 2 };
// Canonical tools policy.mjs decides, and each host's read-only or host-internal tools. Anything else (PowerShell,
// a host's MCP tool names, a new write tool) is refused for a role of the pack and during a run, because the
// policy would pass a name it does not know.
const GOVERNED = new Set(['Read', 'Glob', 'Grep', 'LS', 'Write', 'Edit', 'Bash', 'Agent', 'Task', 'AgentWait', 'WebFetch', 'WebSearch']);

/** A deny for any call the policy cannot judge, made by a role of the pack or during a run; otherwise null. */
export function screen(events, host) {
  for (const event of events) {
    const project = projectOf(event), run = activeRun(project);
    if (run && verify(project, 'enterprise-software-engineering-team', run).state === 'tampered') return { decision: 'deny', reason: 'The run has unresolved integrity or completion-hook failures. Reconcile it before continuing.' };
    const name = String(event.tool_name ?? '');
    if (GOVERNED.has(name) || name.startsWith('mcp__') || SAFE[host]?.has(name)) continue;
    if (event.agent_type || activeRun(projectOf(event))) {
      return { decision: 'deny', reason: `smsai does not govern the tool "${name}" on ${host}, so a role of the team may not use it${event.agent_type ? '' : ' during a run'}. Use the file, shell or agent tools instead.` };
    }
  }
  return null;
}

/** The user's model map: { models: { <host>: { <tier>: <host model id> } } }. Missing is an empty map. */
export function loadConfig(file = process.env.SMSAI_CONFIG || path.join(process.env.SMSAI_HOME || path.join(os.homedir(), '.smsai'), 'config.json')) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw new Error(`cannot read ${file}: ${e.message}`); }
}

/** Installed projects retain the model choices their generated profiles use.
 * Global configuration supplies defaults for hosts not installed in the project.
 * SMSAI_CONFIG remains an explicit operator override, as before.
 */
export function loadProjectConfig(project) {
  const defaults = loadConfig();
  if (process.env.SMSAI_CONFIG) return defaults;
  const real = fs.realpathSync(project);
  const id = createHash('sha256').update(real).digest('hex').slice(0, 16);
  const file = path.join(process.env.SMSAI_HOME || path.join(os.homedir(), '.smsai'), 'projects', `${id}.json`);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return defaults; throw new Error(`cannot read ${file}: ${error.message}`); }
  if (manifest.project !== real) throw new Error(`Project identity mismatch in ${file}`);
  return { ...defaults, models: { ...defaults.models, ...manifest.models } };
}

/** The tier the run's table gives a role when the orchestrator runs on the strongest tier the pack allows. */
export function fixedTier(role, runConfig) {
  const cap = TIERS.indexOf(runConfig.models?.cap ?? 'opus'), floor = TIERS.indexOf(runConfig.models?.floor ?? 'sonnet');
  const step = runConfig.roles?.[role]?.modelStep || 0;
  return TIERS[Math.min(Math.max(cap, 0) + step, floor)];
}

const runConfig = () => JSON.parse(fs.readFileSync(path.join(root, 'skills', 'smsai', 'scripts', 'run-config.json'), 'utf8'));

/** A host model id or tier name becomes the tier the policy checks. Unknown ids are left for the policy to refuse. */
export function tierOf(model, map = {}) {
  if (typeof model !== 'string' || !model) return undefined;
  const lower = model.toLowerCase();
  if (TIERS.includes(lower)) return lower;
  const hit = Object.entries(map).find(([, id]) => String(id).toLowerCase() === lower);
  return hit ? hit[0] : model;
}

/** Puts the tier on a role start: from the requested model when the host passes one, else from the role's pinned model. */
export function withTier(event, host, config, rc = runConfig()) {
  if (event.tool_name !== 'Agent' && event.tool_name !== 'Task') return event;
  const type = String(event.tool_input?.subagent_type ?? '');
  const role = type.includes(':') ? type.slice(type.indexOf(':') + 1) : null;
  if (!role || !rc.roles?.[role]) return event;
  const map = config.models?.[host] || {};
  const asked = event.tool_input.model;
  const tier = asked !== undefined ? tierOf(asked, map) : (map[fixedTier(role, rc)] ? fixedTier(role, rc) : undefined);
  return tier === undefined ? event : { ...event, tool_input: { ...event.tool_input, model: tier } };
}

const projectOf = (event) => process.env.CLAUDE_PROJECT_DIR || process.env.COPILOT_PROJECT_DIR || event.cwd || process.cwd();
const activeRun = (projectDir) => {
  try { return fs.readFileSync(path.join(projectDir, '.agent-team', 'runs', 'enterprise-software-engineering-team', 'ACTIVE'), 'utf8').trim() || null; } catch (error) { return readActive(projectDir, 'enterprise-software-engineering-team')?.run || (error.code === 'ENOENT' ? null : 'unreadable'); }
};

// Under Bun (OpenCode's plugin runtime) process.execPath is the host binary, not Node.
const nodeBinary = () => (process.versions.bun ? process.env.SMSAI_NODE || 'node' : process.execPath);

/** Runs policy.mjs once per canonical event and returns the strictest { decision, reason }. */
export function evaluate(events, { policy = path.join(here, 'policy.mjs') } = {}) {
  let worst = { decision: 'pass', reason: '' };
  for (const event of events) {
    const r = spawnSync(nodeBinary(), [policy], {
      input: JSON.stringify(event), encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, CLAUDE_PROJECT_DIR: projectOf(event) },
    });
    let d = { decision: 'pass', reason: '' };
    if (r.status !== 0 || r.error) d = { decision: 'deny', reason: `The policy hook failed (${r.error?.message || `exit ${r.status}`}), so the call is blocked.` };
    else if (r.stdout.trim()) {
      try {
        const o = JSON.parse(r.stdout).hookSpecificOutput || {};
        d = { decision: o.permissionDecision || 'deny', reason: o.permissionDecisionReason || '' };
      } catch { d = { decision: 'deny', reason: 'The policy hook gave an unreadable answer, so the call is blocked.' }; }
    }
    if (!(d.decision in RANK)) d = { decision: 'deny', reason: `Unknown policy decision ${d.decision}.` };
    if (process.env.SMSAI_TRACE) {
      // Opt-in decision log for troubleshooting: which call, which role, what the policy said. No tool input is kept.
      try { fs.appendFileSync(process.env.SMSAI_TRACE, `${JSON.stringify({ time: new Date().toISOString(), phase: event.hook_event_name, tool: event.tool_name, role: event.agent_type ?? null, decision: d.decision, reason: d.reason })}\n`); } catch { /* tracing never blocks */ }
    }
    if (!/^pre/i.test(event.hook_event_name) && d.decision !== 'pass') recordCompletionFailure(event, d.reason);
    if (RANK[d.decision] > RANK[worst.decision]) worst = d;
  }
  return worst;
}

function recordCompletionFailure(event, reason) {
  const project = projectOf(event), run = activeRun(project);
  if (run && /^[A-Za-z0-9-]+$/.test(run) && !mark(project, 'enterprise-software-engineering-team', run, ['completion-hook failure'], 'host bridge')) throw new Error(`Cannot retain completion-hook failure: ${reason}`);
}

/** One hook call: host event in, host response out. */
export async function handle(host, raw, { config, eventName } = {}) {
  if (!Object.hasOwn(ADAPTERS, host)) throw new Error(`unknown host ${host}; expected ${Object.keys(ADAPTERS).join(', ')}`);
  const adapter = await import(new URL(ADAPTERS[host], import.meta.url));
  let input;
  try { input = JSON.parse(raw); } catch { input = null; }
  if (input && eventName && !input.hook_event_name && !input.event) input.hook_event_name = eventName;
  const phase = input?.hook_event_name || input?.event || eventName || 'PreToolUse';
  let events;
  try {
    config ??= loadProjectConfig(projectOf(input || {}));
    events = (adapter.normalizeEvents ? adapter.normalizeEvents(input) : [adapter.normalizeEvent(input)]).map((e) => withTier(e, host, config));
  } catch (error) {
    // A shape the adapter cannot translate is refused while a run is active or when a role of the pack made it;
    // otherwise it is the user's own session and the host's permissions stay in control.
    const projectDir = input?.cwd && path.isAbsolute(input.cwd) ? projectOf(input) : process.cwd();
    const role = String(input?.agent_type ?? input?.agentType ?? '');
    const governed = activeRun(projectDir) || (role && role !== 'jarvis');
    if (!governed) return { out: {}, error: error.message };
    if (!/^pre/i.test(phase)) recordCompletionFailure({ cwd: projectDir }, error.message);
    const d = { decision: 'deny', reason: `smsai could not check this call, so it is blocked: ${error.message}` };
    return { out: render(adapter, d, { hook_event_name: /^pre/i.test(phase) ? 'PreToolUse' : 'PostToolUse' }), error: error.message };
  }
  const d = (/^pre/i.test(phase) && screen(events, host)) || evaluate(events);
  if (host === 'codex' && d.decision === 'pass') {
    const project = projectOf(events[0]), run = activeRun(project);
    if (run) {
      try { recordCodexEvidence(project, 'enterprise-software-engineering-team', run, events, /^pre/i.test(phase) ? 'pre' : 'post'); }
      catch (error) {
        recordCompletionFailure(events[0], error.message);
        return { out: render(adapter, { decision: 'deny', reason: `Native Codex evidence could not be retained: ${error.message}` }, events[0]) };
      }
    }
  }
  return { out: render(adapter, d, events[0]) };
}

function render(adapter, d, event) {
  return adapter.renderDecision.length >= 2 ? adapter.renderDecision(d, event) : adapter.renderDecision(d);
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const host = opt('--host');
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch { /* no input */ }
  const { out, error } = await handle(host, raw, { eventName: opt('--event') });
  if (error) process.stderr.write(`smsai bridge: ${error}\n`);
  process.stdout.write(JSON.stringify(out));
}

const isMain = () => { try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (isMain()) {
  main().catch((e) => {
    // Exit 2 blocks on Codex and on Copilot; the reason goes to standard error.
    process.stderr.write(`smsai bridge failed, so the call is blocked: ${e.message}\n`);
    process.exitCode = 2;
  });
}
