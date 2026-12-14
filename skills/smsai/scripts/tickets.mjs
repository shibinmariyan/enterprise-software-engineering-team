// The team's records of its tickets: one status log for each ticket, and a tracker built from those logs.
// Used by run.mjs only. Nothing here calls a model or the network.
//
// One rule decides the shape: a record that can be worked out is generated, not kept. So the script keeps one file
// for each ticket, `tickets/<id>/status.jsonl`, with one line for each event. A ticket's state now,
// the tracker and the board are all worked out from those lines, and the tracker can be deleted and built again.
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './storage.mjs';

export const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
export const PRIORITIES = ['P1', 'P2', 'P3'];
export const SIZES = ['S', 'M', 'L'];
/** Where a ticket id came from: `user` (the user gave it), `generated` (the script made it), or the plain name of the ticketing system
 * the orchestrator read it from, through a connector the user set up (`jira`, `clickup`, `zoho-sprints`). A label: nothing here checks it. */
export const SOURCE = /^[a-z0-9][a-z0-9-]{0,29}$/;
/** A feature is a short name: the part of the product a ticket works on. A ticket may name several, or none. */
export const FEATURE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** States a person or the orchestrator may put a ticket in. Every other state is set by the run script as the run moves. */
export const SIDE = ['WAITING_FOR_USER', 'BLOCKED'];
const FINAL = ['DONE', 'ABORTED', 'CLOSED'];
/** The status of a ticket while a stage is running. A stage this table does not name gives IN_PROGRESS. */
const STAGE_STATUS = {
  onboarding: 'REQUIREMENTS', requirements: 'REQUIREMENTS',
  design: 'DESIGN', 'db-assessment': 'DESIGN', 'db-design': 'DESIGN', 'db-alignment': 'DESIGN', 'test-plan': 'DESIGN',
  backend: 'IN_DEV', frontend: 'IN_DEV', infrastructure: 'IN_DEV',
  'db-review': 'IN_REVIEW', 'security-review': 'IN_REVIEW',
  qa: 'IN_QA',
};
export const statusOfStage = (id) => (Object.hasOwn(STAGE_STATUS, id) ? STAGE_STATUS[id] : 'IN_PROGRESS');

export const recordsDir = (project) => path.join(project, '.agent-team', 'records');
const ticketsDir = (project) => path.join(recordsDir(project), 'tickets');
const logFile = (project, id) => path.join(ticketsDir(project), id, 'status.jsonl');
export const trackerFile = (project) => path.join(recordsDir(project), 'TRACKER.md');

export const exists = (project, id) => ID.test(id) && fs.existsSync(logFile(project, id));

/** A title or a reason as it is stored: one line, no control characters, at most `max` characters. */
export const clean = (text, max) => String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** A ticket id made from the date and a short title. No counter: the records folder is local, so two machines would give out the same number. */
export function idFromTitle(title, now = new Date()) {
  const slug = clean(title, 200).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return slug ? `${now.toISOString().slice(0, 10)}-${slug}` : '';
}

/** Every event of a ticket, oldest first. Throws when a line cannot be read: a damaged log is reported, never guessed at. */
export function events(project, id) {
  const out = [];
  const lines = fs.readFileSync(logFile(project, id), 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let e;
    try { e = JSON.parse(lines[i]); } catch { throw new Error(`line ${i + 1} of the status log of ticket ${id} is not valid JSON`); }
    if (!e || typeof e !== 'object' || typeof e.to !== 'string' || typeof e.time !== 'string') throw new Error(`line ${i + 1} of the status log of ticket ${id} has no status or no time`);
    out.push(e);
  }
  if (!out.length) throw new Error(`the status log of ticket ${id} is empty`);
  return out;
}

/** The ticket as it stands now, worked out from its events. */
export function stateOf(project, id) {
  const all = events(project, id);
  const t = { id, title: id, priority: '', size: '', source: '', features: [], files: [], status: all[0].to, with: '', before: '', run: '', review: 0, qa: 0, created: all[0].time, updated: all[0].time };
  for (const e of all) {
    // `before` is the status to go back to from a side state.
    if (SIDE.includes(e.to) && !SIDE.includes(t.status)) t.before = t.status;
    t.status = e.to; t.updated = e.time;
    if (typeof e.with === 'string') t.with = e.with;
    if (typeof e.run === 'string') t.run = e.run;
    // A loop is one time the work was sent back: counted from the log itself, so it cannot differ from it.
    if (e.to === 'REVIEW_CHANGES' && e.from !== e.to) t.review++;
    if (e.to === 'QA_FAILED' && e.from !== e.to) t.qa++;
    if (Array.isArray(e.set?.features)) t.features = e.set.features.filter((x) => typeof x === 'string');
    if (Array.isArray(e.set?.files)) t.files = e.set.files.filter((x) => typeof x === 'string');
    for (const k of ['title', 'priority', 'size', 'source']) if (e.set && typeof e.set[k] === 'string') t[k] = e.set[k];
  }
  return t;
}

/** Adds one event to a ticket's log and builds the tracker again. `to` left out keeps the status. Returns the ticket's new state. */
export function record(project, id, { to, ...rest }, { io = fs } = {}) {
  if (!ID.test(id)) throw new Error(`"${id}" is not a ticket id`);
  const file = logFile(project, id), isNew = !fs.existsSync(file);
  if (isNew && to !== 'NEW') throw new Error(`ticket ${id} does not exist`);
  const from = isNew ? '' : stateOf(project, id).status;
  if (rest.deliveryId !== undefined) {
    if (typeof rest.deliveryId !== 'string' || !/^[a-f0-9-]{36}$/.test(rest.deliveryId)) throw new Error('Invalid ticket delivery id.');
    const matches = isNew ? [] : events(project, id).filter(e => e.deliveryId === rest.deliveryId);
    if (matches.length > 1) throw new Error('Duplicate ticket delivery ids; inspect the log.');
    if (matches.length) {
      const previous = matches[0];
      if ((to && previous.to !== to) || Object.entries(rest).some(([key, value]) => value !== undefined
          && (value !== '' || key === 'with') && JSON.stringify(previous[key]) !== JSON.stringify(value))) throw new Error('Ticket delivery id was reused with different content.');
      rebuild(project);
      return stateOf(project, id);
    }
  }
  const e = { time: new Date().toISOString(), ticket: id, from, to: to || from };
  for (const [k, v] of Object.entries(rest)) if (v !== undefined && (v !== '' || k === 'with')) e[k] = v;
  const prior = isNew ? '' : fs.readFileSync(file, 'utf8');
  // The runner lock serializes writers. Replace the complete validated log so a
  // stopped write cannot leave a partial final JSON line in the authoritative record.
  writeFileAtomic(file, `${prior}${prior && !prior.endsWith('\n') ? '\n' : ''}${JSON.stringify(e)}\n`, { io });
  rebuild(project);
  return stateOf(project, id);
}

/** Every ticket that has a status log: `{ tickets, damaged }`. A ticket whose log cannot be read is listed apart, with the reason. */
export function all(project) {
  const dir = ticketsDir(project), tickets = [], damaged = [];
  if (!fs.existsSync(dir)) return { tickets, damaged };
  for (const name of fs.readdirSync(dir).sort()) {
    if (!ID.test(name) || !fs.existsSync(logFile(project, name))) continue;
    try { tickets.push(stateOf(project, name)); } catch (e) { damaged.push({ id: name, why: e.message }); }
  }
  return { tickets, damaged };
}

const cell = (s) => String(s === 0 ? '0' : s || '–').replace(/\|/g, '\\|');
const when = (iso) => String(iso).slice(0, 16).replace('T', ' ');

/** The tracker's text, from every ticket's log. */
export function trackerText(project) {
  const { tickets, damaged } = all(project);
  const open = tickets.filter((t) => t.status !== 'CLOSED'), closed = tickets.filter((t) => t.status === 'CLOSED');
  const row = (t) => `| ${[t.id, t.source, t.priority, t.title, t.features.join(', '), t.size, t.status, t.with, t.review, t.qa, when(t.updated)].map(cell).join(' | ')} |`;
  const head = '| Ticket | Id from | Priority | Title | Features | Size | Status | With | Review loops | QA loops | Updated (UTC) |\n|---|---|---|---|---|---|---|---|---|---|---|';
  const log = [];
  for (const t of tickets) for (const e of events(project, t.id)) log.push(e);
  log.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  const out = ['# Tracker', '', 'Generated by the run script from each ticket\'s status log. Do not edit this file: the next status change writes it again.', '', '## Open tickets', ''];
  out.push(open.length ? `${head}\n${open.map(row).join('\n')}` : 'None.');
  out.push('', '## Closed tickets', '', closed.length ? `${head}\n${closed.map(row).join('\n')}` : 'None.');
  if (damaged.length) out.push('', '## Tickets whose status log cannot be read', '', ...damaged.map((d) => `- ${d.id}: ${d.why}`));
  out.push('', '## Activity, newest first (the last 50 events)', '');
  out.push(log.length ? log.slice(0, 50).map((e) => `- ${when(e.time)} ${e.ticket}: ${e.from && e.from !== e.to ? `${e.from} → ${e.to}` : e.to}${e.by ? `, by ${cell(e.by)}` : ''}${e.why ? `. ${cell(e.why)}` : ''}`).join('\n') : 'None.');
  return `${out.join('\n')}\n`;
}

export function rebuild(project) {
  fs.mkdirSync(recordsDir(project), { recursive: true });
  writeFileAtomic(trackerFile(project), trackerText(project));
  writeIndex(project); // the index shows each ticket's status, so it follows the tracker
}

/** The board: at most 15 lines, for the start of a session. It reads; it writes nothing. */
export function board(project, now = Date.now()) {
  const { tickets, damaged } = all(project);
  if (!tickets.length && !damaged.length) return 'No tickets yet. Make one with: ticket new <id> --title <words>';
  const list = (ts, f) => { const x = ts.map(f); return x.length > 5 ? `${x.slice(0, 5).join('; ')}; and ${x.length - 5} more` : x.join('; '); };
  const pick = (f) => tickets.filter(f);
  const lines = [];
  const add = (label, ts, f = (t) => `${t.id} (${t.status})`) => { if (ts.length) lines.push(`${label}: ${list(ts, f)}`); };
  add('Waits for the user\'s approval', pick((t) => t.status.endsWith('_REVIEW')));
  add('Waits for the user', pick((t) => t.status === 'WAITING_FOR_USER' || t.status === 'READY_FOR_USER'));
  add('Blocked or sent back', pick((t) => ['BLOCKED', 'REVIEW_CHANGES', 'QA_FAILED'].includes(t.status)));
  add('In progress', pick((t) => !FINAL.includes(t.status) && t.status !== 'NEW' && !t.status.endsWith('_REVIEW') && !['WAITING_FOR_USER', 'READY_FOR_USER', 'BLOCKED', 'REVIEW_CHANGES', 'QA_FAILED'].includes(t.status)), (t) => `${t.id} (${t.status}${t.with ? `, with ${t.with}` : ''})`);
  add('Not started', pick((t) => t.status === 'NEW'), (t) => t.id);
  add('Stopped, not closed', pick((t) => t.status === 'ABORTED'), (t) => t.id);
  const week = now - 7 * 24 * 3600 * 1000;
  add('Finished in the last 7 days', pick((t) => (t.status === 'DONE' || t.status === 'CLOSED') && Date.parse(t.updated) >= week), (t) => t.id);
  if (damaged.length) lines.push(`Status log cannot be read: ${list(damaged, (d) => d.id)}. Tell the user.`);
  if (!lines.length) lines.push('Every ticket is closed, and none was finished in the last 7 days.');
  return [`Board: ${tickets.filter((t) => t.status !== 'CLOSED').length} open ticket(s), ${tickets.filter((t) => t.status === 'CLOSED').length} closed.`, ...lines].slice(0, 15).join('\n');
}

/** Whether a ticket may be moved to a side state, or back from one. Returns the new status, or throws with the reason. */
export function moveTarget(t, word) {
  if (word === 'RESUME') {
    if (!SIDE.includes(t.status)) throw new Error(`ticket ${t.id} is ${t.status}, not waiting or blocked, so there is nothing to resume`);
    return t.before || 'NEW';
  }
  if (!SIDE.includes(word)) throw new Error(`a ticket is moved by hand only to ${SIDE.join(' or ')}, or back with RESUME. Every other status is set by the run script as the run moves`);
  if (FINAL.includes(t.status)) throw new Error(`ticket ${t.id} is ${t.status}; it cannot be moved`);
  if (t.status === word) throw new Error(`ticket ${t.id} is already ${word}`);
  return word;
}
export const isFinal = (status) => FINAL.includes(status);

// ---- The ticket's folder in the project: docs/changes/<ticket-id>/, committed with the code.
//   plan.md    the role that designs writes it: the files to change and the activities. The user approves it; nothing changes it after.
//   results.md the role that tests writes it when QA passes.
//   record.md  this script writes it at the commit, whole, from what each stage was measured to change and from each role's handoff.
// Each file has one writer. docs/changes/INDEX.md lists the folders; it is generated and is not committed.

const changesDir = (project) => path.join(project, 'docs', 'changes');
export const folderOf = (id) => `docs/changes/${id}`;
export const planOf = (id) => `${folderOf(id)}/plan.md`;
export const recordOf = (id) => `${folderOf(id)}/record.md`;
export const INDEX = 'docs/changes/INDEX.md';

/** The header of a plan or a record: `ticket:`, `title:` and `features: [a, b]` in its first 15 lines. Missing lines give empty values. */
export function headerOf(text) {
  const h = { ticket: '', title: '', features: [] };
  for (const line of String(text).split('\n').slice(0, 15)) {
    const m = /^(ticket|title|features):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    if (m[1] === 'features') h.features = m[2].replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).filter((x) => FEATURE.test(x));
    else h[m[1]] = m[2].trim();
  }
  return h;
}

/** Every ticket folder in the project: `{ ticket, title, features, plan, results, record }`, a path or '' for each file. These are committed, so every machine sees them. */
export function folders(project) {
  const dir = changesDir(project), out = [];
  if (!fs.existsSync(dir)) return out;
  for (const n of fs.readdirSync(dir).sort()) {
    if (!ID.test(n) || !fs.statSync(path.join(dir, n)).isDirectory()) continue;
    const has = (f) => (fs.existsSync(path.join(dir, n, f)) ? `${folderOf(n)}/${f}` : '');
    const plan = has('plan.md'), record = has('record.md'), results = has('results.md');
    if (!plan && !record && !results) continue;
    // The plan's header comes first; a ticket that took the light path has only the record's.
    const h = headerOf(plan || record ? fs.readFileSync(path.join(project, plan || record), 'utf8') : '');
    out.push({ ticket: n, title: h.title, features: h.features, plan, results, record });
  }
  return out;
}

/** The feature names in use: from the committed ticket folders and from this machine's tickets. */
export function knownFeatures(project) {
  const names = new Set();
  for (const h of folders(project)) h.features.forEach((x) => names.add(x));
  for (const t of all(project).tickets) t.features.forEach((x) => names.add(x));
  return [...names].sort();
}

/** Every ticket that names a feature: from the committed folders and from this machine's tickets, one line for each ticket. */
export function byFeature(project, name) {
  const rows = new Map();
  for (const h of folders(project)) if (h.features.includes(name)) rows.set(h.ticket, `${h.ticket}: ${h.title || 'no title'} (${folderOf(h.ticket)}/)`);
  for (const t of all(project).tickets) if (t.features.includes(name)) rows.set(t.id, `${t.id}: ${t.title} (${t.status}${rows.has(t.id) ? `; ${folderOf(t.id)}/` : ''})`);
  return [...rows.keys()].sort().map((k) => rows.get(k));
}

/**
 * Writes the ticket's record, whole, and returns its path from the project root. Only this script writes that file.
 * `stages` are `{ id, role, when, files: [{ file, change, listed }], notes: [string] }`; `facts` are lines shown at the top.
 */
export function writeRecord(project, t, stages, facts, planText) {
  const rel = recordOf(t.id), file = path.join(project, rel), hasPlan = fs.existsSync(path.join(project, planOf(t.id)));
  const out = [`ticket: ${t.id}`, `title: ${t.title}`, `features: [${t.features.join(', ')}]`, '', `# ${t.id}: ${t.title} — what was changed`, '',
    'Written by the run script at the commit, from what each stage was measured to change and from each role\'s own handoff. Nobody typed the file tables. An edit to this file is overwritten.', '',
    ...facts.map((x) => `- ${x}`), `- The plan: ${hasPlan ? '[plan.md](plan.md), as the user approved it.' : 'none. No design stage ran: the task took the light path.'}`,
    `- The test results: ${fs.existsSync(path.join(project, folderOf(t.id), 'results.md')) ? '[results.md](results.md).' : 'no results file was written.'}`, ''];
  if (!hasPlan && planText) out.push('## The plan the user approved', '', 'As the orchestrator wrote it in the run folder:', '', ...planText.trim().split('\n').map((l) => `> ${l}`), '');
  for (const s of stages) {
    out.push(`## Stage ${s.id} (${s.role})`, '', `Ended ${when(s.when) || 'at a time that was not recorded'} UTC.`, '');
    if (s.notes.length) out.push(...s.notes.map((n) => `- ${n}`), '');
    out.push(s.files.length ? `| File | Change, against the last commit | In the plan? |\n|---|---|---|\n${s.files.map((r) => `| ${[`\`${r.file}\``, r.change, r.listed].map(cell).join(' | ')} |`).join('\n')}` : 'No file was changed.', '');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${out.join('\n').replace(/\n+$/, '')}\n`);
  return rel;
}

// A generated file that must stay out of the project's history goes into the repository's own exclude file, which is not committed.
function excludeFromGit(project, rel) {
  const info = path.join(project, '.git', 'info'), exclude = path.join(info, 'exclude');
  try {
    if (!fs.statSync(path.join(project, '.git')).isDirectory()) return;
    const have = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    if (have.split('\n').some((l) => l.trim().replace(/^\//, '') === rel)) return;
    fs.mkdirSync(info, { recursive: true });
    fs.writeFileSync(exclude, `${have}${have && !have.endsWith('\n') ? '\n' : ''}${rel}\n`);
  } catch { /* a worktree or a read-only .git: the file then shows in `git status`, and the commit never stages it */ }
}

/** The index of the ticket folders, for reading: generated from the folders and from this machine's records, and left out of git. */
export function writeIndex(project) {
  const list = folders(project);
  if (!list.length) return false;
  const local = new Map(all(project).tickets.map((t) => [t.id, t]));
  const link = (p, word) => (p ? `[${word}](${p.replace('docs/changes/', '')})` : '–');
  const rows = list.map((h) => `| ${[h.ticket, h.title, h.features.join(', '), local.get(h.ticket)?.status || 'not on this machine', link(h.plan, 'plan'), link(h.results, 'results'), link(h.record, 'record')].map(cell).join(' | ')} |`);
  const text = ['# Tickets', '', 'Generated by the run script from the folders beside this file. It is not committed, so it cannot conflict between branches: build it again with `board --rebuild`. Do not edit it.', '',
    '| Ticket | Title | Features | Status here | Plan | Results | Record |', '|---|---|---|---|---|---|---|', ...rows, ''].join('\n');
  excludeFromGit(project, INDEX);
  writeFileAtomic(path.join(project, INDEX), text);
  return true;
}

// ---- The plan's file list: what the user approves at the gate, and what a role may then write.

const MARKS = ['new', 'modify', 'delete', 'read-only'];
const NEVER_LISTED = ['.git', '.claude', '.claude-plugin', '.agent-team', 'node_modules'];
/** A path that needs no entry in the plan: a document is each role's own output, and the pack's folder is never a role's. */
export const outsideList = (rel) => !rel || rel.startsWith('..') || rel.startsWith('docs/') || rel.startsWith('.agent-team/');

/**
 * The file list of a ticket's plan: `{ file, sha, files: [{ mark, glob, roles }], problems }`, or null when the ticket has no plan.
 * Read from lines of the form "- new: `path` (role)" (also modify, delete, read-only) under the heading "## Files to change".
 * A path may be a pattern (`backend/tests/**`). A path that leaves the project, or reaches a folder no role may write, is a problem.
 * The role in brackets is who writes the file: one name, or several with commas. With no brackets, `roles` is empty and the entry
 * is open to every role that writes code. `roleNames` are the roles an entry may name; brackets that hold anything else are a problem.
 */
export function planFiles(project, id, hash, roleNames = null) {
  const rel = planOf(id), file = path.join(project, rel);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8'), lines = text.split('\n'), files = [], problems = [];
  let inside = false;
  for (const line of lines) {
    if (/^##\s/.test(line)) { inside = /^##\s+Files to change\b/i.test(line); continue; }
    if (!inside) continue;
    const m = /^\s*[-*]\s*(new|modify|delete|read-only)\s*:\s*`([^`]+)`(?:\s*\(([^)]*)\))?/i.exec(line);
    if (!m) continue;
    const mark = m[1].toLowerCase(), glob = m[2].trim().replace(/^\.\//, '');
    if (!MARKS.includes(mark)) continue;
    const parts = glob.split('/');
    if (!glob || glob.startsWith('/') || parts.includes('..') || parts.some((p) => NEVER_LISTED.includes(p)) || /[\s\\]/.test(glob)) { problems.push(`\`${glob}\` cannot be approved: it leaves the project, or it reaches a folder no role may write`); continue; }
    const roles = mark === 'read-only' || m[3] === undefined ? [] : [...new Set(m[3].split(/\s*(?:,|\band\b)\s*/i).map((x) => x.trim().toLowerCase()).filter(Boolean))];
    const unknown = roleNames ? roles.filter((r) => !roleNames.includes(r)) : [];
    if (unknown.length || (m[3] !== undefined && mark !== 'read-only' && !roles.length)) { problems.push(`\`${glob}\` cannot be approved: the brackets after it must hold the role that writes the file (${(roleNames || []).join(', ')}), and they hold "${m[3].trim()}"`); continue; }
    files.push({ mark, glob, roles });
  }
  // The whole plan is what the user approved: a change anywhere in it is a change to the plan.
  return { file: rel, sha: hash(text), files, problems };
}
