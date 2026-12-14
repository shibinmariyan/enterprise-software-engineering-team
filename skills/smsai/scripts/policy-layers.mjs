#!/usr/bin/env node
// Policy layers: lets an organisation and a project adjust this pack's policy without regenerating it.
//
//   1. the pack's own policy (hooks/policy.json)                      the baseline
//   2. ~/.agent-team/policy/<pack>/org.json                         the organisation's file, on the user's machine
//   3. <project>/agent-team.policy.json                                the project's file, shared in the repository
//   4. ~/.agent-team/policy/<pack>/projects/<project-hash>.json     what this developer approved for this project
//
// Any layer may tighten. Loosening is limited to the settings named in ADJUSTABLE, to adding write paths, and to
// taking a path off a reserved rule the pack marks as adjustable.
// The organisation's file loosens directly. The project's file only requests a loosening: the request takes effect
// when the developer approves it with `policy-layers.mjs approve` in a terminal. Everything else is the fixed floor.
//
// Limits: the files on the user's machine are outside the project, but a role runs as the same user. Without the host
// sandbox they are a guardrail, not a prevention. The hook refuses the direct routes to them.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export const PROJECT_FILE = 'agent-team.policy.json';
export const ORDER = ['allowed', 'gated', 'forbidden'];
export const CATEGORIES = ['database', 'delete-outside-scope', 'deploy', 'local-write', 'network', 'outbound-message', 'package-install',
  'privilege-change', 'publish', 'read', 'secret-access', 'spend', 'vcs-local', 'vcs-remote'];
// The only levels a layer may lower, each with the lowest level it may reach. Every other level can only be raised.
export const ADJUSTABLE = { 'package-install': 'allowed' };
const KEYS = ['version', 'note', 'levels', 'writePaths', 'reservedPaths', 'forbiddenPaths', 'secretPaths', 'protectedBranches'];
const NEVER = ['.git', '.claude', '.claude-plugin', '.agent-team', 'node_modules'];
const rank = (level) => ORDER.indexOf(level);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The source of a regular expression that matches what a glob matches. `**` crosses folders, `*` and `?` do not. */
function globSource(glob, any = '.*', one = '[^/]') {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { i++; if (glob[i + 1] === '/') { re += `(?:${any}/)?`; i++; } else re += any; }
    else if (c === '*') re += `${one}*`;
    else if (c === '?') re += one;
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return re;
}

/** Problems with a glob a layer gives, or none. `adds` is true for a write path being added, which has stricter rules. */
function globProblems(glob, adds, base) {
  if (typeof glob !== 'string' || !glob || glob.length > 200) return ['is not a path pattern of 1 to 200 characters'];
  if (/[\\\s]/.test(glob) || glob.startsWith('/') || glob.startsWith('~') || glob.split('/').includes('..')) return ['must be a plain path inside the project, with no `..`, no leading `/` and no spaces'];
  if (!adds) return [];
  const parts = glob.split('/');
  if (/^[*?]+$/.test(parts[0])) return ['starts with a wildcard, which would cover the whole project'];
  if (parts.some((p) => NEVER.includes(p))) return [`reaches a folder no role may write (${NEVER.join(', ')})`];
  if (glob === PROJECT_FILE) return ['is the policy file itself'];
  const sample = glob.replace(/\*\*/g, 'x').replace(/[*?]/g, 'x');
  const hit = (list) => (list || []).some((p) => new RegExp(p, 'i').test(sample) || new RegExp(p, 'i').test(` ${sample}`));
  if (hit(base.protectedPaths)) return ['matches a protected path'];
  if (hit(base.secretPaths)) return ['matches a secret path'];
  return [];
}

/** Reads one layer's data into a list of changes. Checks shape only; whether a change is allowed is decided when it is applied. */
export function readChanges(data, roles) {
  const changes = [], problems = [];
  if (!isObject(data)) return { changes, problems: ['is not a JSON object'] };
  if (data.version !== 1) problems.push('`version` must be 1');
  for (const k of Object.keys(data)) if (!KEYS.includes(k)) problems.push(`unknown setting \`${k}\` (known: ${KEYS.join(', ')})`);
  if (data.note !== undefined && typeof data.note !== 'string') problems.push('`note` must be text');
  const roleOk = (r, star) => (star && r === '*') || roles.includes(r);

  if (data.levels !== undefined) {
    if (!isObject(data.levels)) problems.push('`levels` must be an object of role to categories');
    else for (const [role, cats] of Object.entries(data.levels)) {
      if (!roleOk(role, true)) { problems.push(`levels: "${role}" is not a role of this pack (use a role name or "*")`); continue; }
      if (!isObject(cats)) { problems.push(`levels.${role} must be an object of category to level`); continue; }
      for (const [cat, level] of Object.entries(cats)) {
        if (!CATEGORIES.includes(cat)) problems.push(`levels.${role}: "${cat}" is not a category (known: ${CATEGORIES.join(', ')})`);
        else if (!ORDER.includes(level)) problems.push(`levels.${role}.${cat}: "${level}" is not a level (${ORDER.join(', ')})`);
        else changes.push({ kind: 'level', role, cat, level });
      }
    }
  }
  if (data.writePaths !== undefined) {
    if (!isObject(data.writePaths)) problems.push('`writePaths` must be an object of role to { add, remove }');
    else for (const [role, edit] of Object.entries(data.writePaths)) {
      if (!roleOk(role, false)) { problems.push(`writePaths: "${role}" is not a role of this pack`); continue; }
      if (!isObject(edit) || Object.keys(edit).some((k) => k !== 'add' && k !== 'remove')) { problems.push(`writePaths.${role} must be { "add": [...], "remove": [...] }`); continue; }
      for (const key of ['remove', 'add']) {
        if (edit[key] === undefined) continue;
        if (!Array.isArray(edit[key])) { problems.push(`writePaths.${role}.${key} must be a list`); continue; }
        for (const glob of edit[key]) changes.push({ kind: key === 'add' ? 'add-path' : 'remove-path', role, glob });
      }
    }
  }
  if (data.reservedPaths !== undefined) {
    if (!isObject(data.reservedPaths)) problems.push('`reservedPaths` must be an object of role to { add, remove }');
    else for (const [role, edit] of Object.entries(data.reservedPaths)) {
      if (!roleOk(role, false)) { problems.push(`reservedPaths: "${role}" is not a role of this pack`); continue; }
      if (!isObject(edit) || Object.keys(edit).some((k) => k !== 'add' && k !== 'remove')) { problems.push(`reservedPaths.${role} must be { "add": [...], "remove": [...] }`); continue; }
      for (const key of ['remove', 'add']) {
        if (edit[key] === undefined) continue;
        if (!Array.isArray(edit[key])) { problems.push(`reservedPaths.${role}.${key} must be a list`); continue; }
        for (const glob of edit[key]) changes.push({ kind: key === 'add' ? 'reserve' : 'unreserve', role, glob });
      }
    }
  }
  for (const [key, kind] of [['forbiddenPaths', 'forbid'], ['secretPaths', 'secret'], ['protectedBranches', 'branch']]) {
    if (data[key] === undefined) continue;
    if (!Array.isArray(data[key])) { problems.push(`\`${key}\` must be a list`); continue; }
    for (const value of data[key]) changes.push({ kind, value });
  }
  return { changes, problems };
}

/** The name a loosening request is approved under. */
export const requestId = (c) => (c.kind === 'level' ? `level ${c.role} ${c.cat} ${c.level}` : c.kind === 'unreserve' ? `unreserve ${c.role} ${c.glob}` : `write-path ${c.role} ${c.glob}`);

/**
 * Applies the layers to a view of the pack's policy. Pure: no file access.
 * view: { roles: { <role>: { levels, writePaths } }, reservedPaths, forbiddenPaths, secretPaths, protectedPaths, protectedBranches }
 * layers: [{ name, kind: 'org' | 'project', data }], in the order they apply. approved: the request ids the developer approved.
 * Returns { view, secretGlobs, notes, problems, pending }.
 */
export function applyLayers(view, layers, approved = []) {
  const out = structuredClone(view);
  out.forbiddenPaths = [...(out.forbiddenPaths || [])];
  out.reservedPaths = out.reservedPaths || [];
  const secretGlobs = [], notes = [], problems = [], pending = [];
  const roles = Object.keys(view.roles);
  const loosen = (layer, change, text, apply) => {
    if (layer.kind === 'org') { apply(); notes.push(`loosened by ${layer.name}: ${text}`); return; }
    const id = requestId(change);
    if (approved.includes(id)) { apply(); notes.push(`loosened by ${layer.name}, approved by you: ${text}`); }
    else pending.push({ id, text, layer: layer.name });
  };
  for (const layer of layers) {
    const read = readChanges(layer.data, roles);
    problems.push(...read.problems.map((p) => `${layer.name}: ${p}`));
    for (const c of read.changes) {
      const bad = (why) => problems.push(`${layer.name}: ${why}`);
      if (c.kind === 'level') {
        for (const role of c.role === '*' ? roles : [c.role]) {
          const levels = out.roles[role].levels;
          if (!levels) continue; // a view without levels (the run script's fallback): nothing to set
          const now = levels[c.cat] ?? 'forbidden';
          if (rank(c.level) > rank(now)) { levels[c.cat] = c.level; notes.push(`tightened by ${layer.name}: ${c.cat} for ${role} is ${c.level} (was ${now})`); }
          else if (rank(c.level) < rank(now)) {
            const floor = ADJUSTABLE[c.cat];
            if (!floor || rank(c.level) < rank(floor)) { bad(`levels.${c.role}.${c.cat}: "${c.cat}" for ${role} is ${now} and cannot be lowered to ${c.level}. Only these can be lowered: ${Object.entries(ADJUSTABLE).map(([k, v]) => `${k} (down to ${v})`).join(', ')}`); continue; }
            const one = { ...c, role };
            loosen(layer, one, `${c.cat} for ${role} is ${c.level} (was ${now})`, () => { levels[c.cat] = c.level; });
          }
        }
      } else if (c.kind === 'remove-path') {
        const list = out.roles[c.role].writePaths;
        if (!Array.isArray(list) || !list.includes(c.glob)) { bad(`writePaths.${c.role}.remove: "${c.glob}" is not one of the role's write paths (${(list || []).join(', ') || 'none'})`); continue; }
        out.roles[c.role].writePaths = list.filter((g) => g !== c.glob);
        notes.push(`tightened by ${layer.name}: ${c.role} no longer writes ${c.glob}`);
      } else if (c.kind === 'add-path') {
        const base = view.roles[c.role].writePaths;
        if (!Array.isArray(base)) { bad(`writePaths.${c.role}.add: this role's write paths are not set by a list and cannot be changed`); continue; }
        if (!base.length) { bad(`writePaths.${c.role}.add: ${c.role} is read-only in this pack and stays read-only`); continue; }
        const why = globProblems(c.glob, true, view);
        if (why.length) { bad(`writePaths.${c.role}.add: "${c.glob}" ${why[0]}`); continue; }
        if (out.roles[c.role].writePaths.includes(c.glob)) continue;
        loosen(layer, c, `${c.role} may write ${c.glob}`, () => { out.roles[c.role].writePaths = [...out.roles[c.role].writePaths, c.glob]; });
      } else if (c.kind === 'reserve') {
        // A reserved path a layer adds only narrows: it is checked beside the pack's own rules, never in place of them.
        if (!(view.roles[c.role].writePaths || []).length) { bad(`reservedPaths.${c.role}.add: ${c.role} is read-only in this pack, so nothing can be reserved for it`); continue; }
        const why = globProblems(c.glob, false, view);
        if (why.length) { bad(`reservedPaths.${c.role}.add: "${c.glob}" ${why[0]}`); continue; }
        let rule = out.reservedPaths.find((x) => x.added && x.globs.length === 1 && x.globs[0] === c.glob);
        if (!rule) { rule = { globs: [c.glob], roles: [], what: 'a path this project\'s policy keeps for named roles', added: true }; out.reservedPaths.push(rule); }
        if (!rule.roles.includes(c.role)) { rule.roles.push(c.role); notes.push(`tightened by ${layer.name}: ${c.glob} is written only by ${rule.roles.join(', ')}`); }
      } else if (c.kind === 'unreserve') {
        const base = (view.reservedPaths || []).filter((x) => x.roles.includes(c.role) && x.globs.includes(c.glob));
        if (!base.length) { bad(`reservedPaths.${c.role}.remove: "${c.glob}" is not a path the pack reserves for ${c.role}`); continue; }
        if (base.some((x) => !x.adjustable)) { bad(`reservedPaths.${c.role}.remove: "${c.glob}" is ${base.find((x) => !x.adjustable).what}, which stays reserved. Only these can be taken off: ${(view.reservedPaths || []).filter((x) => x.adjustable).flatMap((x) => x.globs).join(', ')}`); continue; }
        const rules = out.reservedPaths.filter((x) => !x.added && x.adjustable && x.roles.includes(c.role) && x.globs.includes(c.glob));
        if (!rules.length) continue; // an earlier layer already took it off
        loosen(layer, c, `${c.glob} is no longer kept for ${c.role}: any role that writes code may write it`, () => { for (const x of rules) x.globs = x.globs.filter((g) => g !== c.glob); });
      } else if (c.kind === 'forbid' || c.kind === 'secret') {
        const why = globProblems(c.value, false, view);
        if (why.length) { bad(`${c.kind === 'forbid' ? 'forbiddenPaths' : 'secretPaths'}: "${c.value}" ${why[0]}`); continue; }
        const list = c.kind === 'forbid' ? out.forbiddenPaths : secretGlobs;
        if (!list.includes(c.value)) { list.push(c.value); notes.push(`tightened by ${layer.name}: ${c.value} is a ${c.kind === 'forbid' ? 'forbidden' : 'secret'} path`); }
      } else if (c.kind === 'branch') {
        if (typeof c.value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(c.value)) { bad(`protectedBranches: "${c.value}" is not a branch name`); continue; }
        if (!out.protectedBranches) { bad('protectedBranches: this pack does not commit, so it has no protected branches'); continue; }
        if (!out.protectedBranches.includes(c.value)) { out.protectedBranches = [...out.protectedBranches, c.value]; notes.push(`tightened by ${layer.name}: no commit on branch ${c.value}`); }
      }
    }
  }
  return { view: out, secretGlobs, notes, problems, pending };
}

/** Where the layer files of a pack and project live. */
export function layerFiles(pack, projectDir, home = os.homedir()) {
  let real = projectDir;
  try { real = fs.realpathSync(projectDir); } catch { /* a folder that is not there yet keeps its given path */ }
  const dir = path.join(home, '.agent-team', 'policy', pack);
  const id = crypto.createHash('sha256').update(real).digest('hex').slice(0, 16);
  return { dir, org: path.join(dir, 'org.json'), project: path.join(real, PROJECT_FILE), approvals: path.join(dir, 'projects', `${id}.json`), projectDir: real };
}

function readJsonFile(file, name, problems) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { text: '', data: null };
    problems.push(`${name}: cannot be read (${e.code || e.message})`); return { text: '', data: null };
  }
  try { return { text, data: JSON.parse(text) }; } catch (e) { problems.push(`${name}: is not valid JSON (${e.message})`); return { text, data: null }; }
}

/** Reads the layer files and applies them to a view. Returns the result of applyLayers plus { hash, files, active }. */
export function effective(view, pack, projectDir, home = os.homedir()) {
  const files = layerFiles(pack, projectDir, home);
  const problems = [];
  const org = readJsonFile(files.org, 'the organisation file', problems);
  const project = readJsonFile(files.project, `the project file ${PROJECT_FILE}`, problems);
  const appr = readJsonFile(files.approvals, 'the approvals file', problems);
  let approved = [];
  if (appr.data !== null) {
    if (!isObject(appr.data) || appr.data.version !== 1 || !Array.isArray(appr.data.approved) || appr.data.approved.some((a) => typeof a !== 'string')) problems.push('the approvals file: must be { "version": 1, "approved": [...] }');
    else approved = appr.data.approved;
  }
  const layers = [];
  if (org.data !== null) layers.push({ name: 'the organisation file', kind: 'org', data: org.data });
  if (project.data !== null) layers.push({ name: `the project file ${PROJECT_FILE}`, kind: 'project', data: project.data });
  const result = applyLayers(view, layers, approved);
  const active = Boolean(org.text || project.text || appr.text);
  const hash = active ? crypto.createHash('sha256').update(JSON.stringify([org.text, project.text, appr.text])).digest('hex').slice(0, 16) : '';
  return { ...result, problems: [...problems, ...result.problems], hash, files, active, approved };
}

/** The view of a hook policy (hooks/policy.json) that the layers work on. */
export function viewOfPolicy(policy) {
  return {
    roles: Object.fromEntries(Object.entries(policy.callers).map(([k, v]) => [k, { levels: { ...v.levels }, writePaths: Array.isArray(v.writePaths) ? [...v.writePaths] : v.writePaths }])),
    reservedPaths: structuredClone(policy.reservedPaths || []), forbiddenPaths: [...(policy.forbiddenPaths || [])], secretPaths: policy.secretPaths || [], protectedPaths: policy.protectedPaths || [],
    protectedBranches: policy.commit ? [...(policy.commit.protectedBranches || [])] : null,
  };
}

/** The hook policy with a result of `effective` applied, in the shape the hook already reads. */
export function mergedPolicy(policy, eff) {
  const callers = Object.fromEntries(Object.entries(policy.callers).map(([k, v]) => [k, { ...v, levels: eff.view.roles[k].levels, writePaths: eff.view.roles[k].writePaths }]));
  const fileRe = eff.secretGlobs.map((g) => `^ ${globSource(g)}(/.*)?$`);
  const shellRe = eff.secretGlobs.map((g) => ({ category: 'secret-access', pattern: `(^|[\\s/=:])${globSource(g, '\\S*', '[^\\s/]')}(/\\S*)?(\\s|$)` }));
  return {
    ...policy, callers, forbiddenPaths: eff.view.forbiddenPaths, reservedPaths: eff.view.reservedPaths,
    secretPaths: [...policy.secretPaths, ...fileRe], patterns: [...policy.patterns, ...shellRe],
    // The project's policy file is the user's: no member of the team changes it with a file tool.
    protectedPaths: [...policy.protectedPaths, `^${PROJECT_FILE.replace(/\./g, '\\.')}$`],
    ...(policy.commit ? { commit: { ...policy.commit, protectedBranches: eff.view.protectedBranches } } : {}),
    layers: { dir: eff.files.dir, hash: eff.hash },
  };
}

/** The pack's hook policy, when this copy of the pack has one. */
export function packPolicy(here = path.dirname(fileURLToPath(import.meta.url))) {
  try { return JSON.parse(fs.readFileSync(path.join(here, '..', '..', '..', 'hooks', 'policy.json'), 'utf8')); } catch { return null; }
}

/** The report the `show` command and the run script print. */
export function report(eff, pack) {
  const lines = [`Policy layers for ${pack}`];
  const state = (f) => (fs.existsSync(f) ? 'present' : 'not present');
  lines.push(`  organisation file: ${eff.files.org} (${state(eff.files.org)})`);
  lines.push(`  project file:      ${eff.files.project} (${state(eff.files.project)})`);
  lines.push(`  your approvals:    ${eff.files.approvals} (${state(eff.files.approvals)})`);
  if (eff.problems.length) {
    lines.push('', `PROBLEMS (${eff.problems.length}). While any is listed, the hook blocks every call of the team and the run script stops:`);
    lines.push(...eff.problems.map((p) => `  - ${p}`));
  }
  lines.push('', eff.notes.length ? `In effect (${eff.notes.length}):` : 'In effect: the pack\'s own policy, unchanged.');
  lines.push(...eff.notes.map((n) => `  - ${n}`));
  if (eff.pending.length) {
    lines.push('', `Requested by the project file and NOT in effect until you approve (${eff.pending.length}):`, ...eff.pending.map((p) => `  - ${p.text}`));
    lines.push('  To approve, run in a terminal, in the project folder: node <this file> approve');
  }
  lines.push('', `Fixed floor: a level can only be raised, except ${Object.entries(ADJUSTABLE).map(([k, v]) => `${k} (down to ${v})`).join(', ')}. A write path can be added for a role that already writes, never into ${NEVER.join(', ')}, a secret path or a protected path. A reserved path can be added for a role that writes; one can be taken off only where the pack marks the rule as adjustable (container and deployment files).`);
  if (eff.hash) lines.push(`Layer hash: ${eff.hash}`);
  return lines.join('\n');
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const policy = packPolicy();
  if (!policy) { console.error('This copy of the pack has no hooks/policy.json, so the layers have nothing to check against.'); process.exit(1); }
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const eff = effective(viewOfPolicy(policy), policy.pack, projectDir);
  if (command === 'show' && !rest.length) { console.log(report(eff, policy.pack)); process.exit(eff.problems.length ? 1 : 0); }
  if (command === 'approve' && !rest.length) {
    console.log(report(eff, policy.pack));
    if (eff.problems.length) { console.error('\nFix the problems first. Nothing was approved.'); process.exit(1); }
    if (!eff.pending.length) { console.log('\nNothing is waiting for approval.'); return; }
    // An approval is a person's. The team's shell has no terminal, so it cannot answer this question.
    if (!process.stdin.isTTY || !process.stdout.isTTY) { console.error('\nApproval needs a terminal with a person at it. Nothing was approved.'); process.exit(1); }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((resolve) => rl.question(`\nApprove these ${eff.pending.length} for this project, on this machine? Type yes: `, resolve));
    rl.close();
    if (answer.trim() !== 'yes') { console.log('Nothing was approved.'); return; }
    const now = new Date().toISOString();
    const approved = [...new Set([...eff.approved, ...eff.pending.map((p) => p.id)])];
    fs.mkdirSync(path.dirname(eff.files.approvals), { recursive: true });
    fs.writeFileSync(eff.files.approvals, `${JSON.stringify({ version: 1, project: eff.files.projectDir, approvedAt: now, approved }, null, 2)}\n`);
    console.log(`Approved and written to ${eff.files.approvals}`);
    return;
  }
  console.error('Usage: policy-layers.mjs show | approve');
  process.exit(64);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
