// The team's records of its tickets: one status log for each ticket, and a tracker built from those logs.
// Used by run.mjs only. Nothing here calls a model or the network.
//
// One rule decides the shape: a record that can be worked out is generated, not kept. So the script keeps one file
// for each ticket, `tickets/<id>/status.jsonl`, with one line for each event. A ticket's state now,
// the tracker and the board are all worked out from those lines, and the tracker can be deleted and built again.
import fs from 'node:fs';
import path from 'node:path';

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
export function record(project, id, { to, ...rest }) {
  if (!ID.test(id)) throw new Error(`"${id}" is not a ticket id`);
  const file = logFile(project, id), isNew = !fs.existsSync(file);
  if (isNew && to !== 'NEW') throw new Error(`ticket ${id} does not exist`);
  const from = isNew ? '' : stateOf(project, id).status;
  const e = { time: new Date().toISOString(), ticket: id, from, to: to || from };
  for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== '') e[k] = v;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(e)}\n`);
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
  fs.writeFileSync(trackerFile(project), trackerText(project));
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

// ---- The ticket's LLD: one committed file for each ticket, with a header, Part A (the plan) and Part B (the change log).

const lldDir = (project) => path.join(project, 'docs', 'lld');
const START = '<!-- part-b:start (written by the run script at the commit; an edit here is overwritten) -->';
const END = '<!-- part-b:end -->';

/** The header of a ticket LLD: `ticket:`, `title:` and `features: [a, b]` in its first 15 lines. Missing lines give empty values. */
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

/** The LLD file of a ticket, from the project root: the one that exists (`<id>.md`, or `<id>-<short-name>.md`), else `<id>.md`. */
export function lldOf(project, id) {
  const dir = lldDir(project), plain = `${id}.md`;
  const found = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n === plain || (n.startsWith(`${id}-`) && n.endsWith('.md'))).sort() : [];
  return `docs/lld/${found.includes(plain) ? plain : found[0] || plain}`;
}

/** Every ticket LLD in the project that has a header: `{ file, ticket, title, features }`. These files are committed, so every machine sees them. */
export function lldHeaders(project) {
  const dir = lldDir(project), out = [];
  if (!fs.existsSync(dir)) return out;
  for (const n of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, n);
    if (!n.endsWith('.md') || !fs.statSync(f).isFile()) continue;
    const h = headerOf(fs.readFileSync(f, 'utf8'));
    if (h.ticket) out.push({ file: `docs/lld/${n}`, ...h });
  }
  return out;
}

/** The feature names in use: from the committed ticket LLDs, the feature design files, and this machine's tickets. */
export function knownFeatures(project) {
  const names = new Set();
  for (const h of lldHeaders(project)) h.features.forEach((x) => names.add(x));
  const dir = path.join(lldDir(project), 'features');
  if (fs.existsSync(dir)) for (const n of fs.readdirSync(dir)) if (n.endsWith('.md') && FEATURE.test(n.slice(0, -3))) names.add(n.slice(0, -3));
  for (const t of all(project).tickets) t.features.forEach((x) => names.add(x));
  return [...names].sort();
}

/** Every ticket that names a feature: from the committed LLDs and from this machine's tickets, one line for each ticket. */
export function byFeature(project, name) {
  const rows = new Map();
  for (const h of lldHeaders(project)) if (h.features.includes(name)) rows.set(h.ticket, `${h.ticket}: ${h.title || 'no title'} (${h.file})`);
  for (const t of all(project).tickets) if (t.features.includes(name)) rows.set(t.id, `${t.id}: ${t.title} (${t.status}${rows.has(t.id) ? `; ${lldOf(project, t.id)}` : ''})`);
  return [...rows.keys()].sort().map((k) => rows.get(k));
}

/**
 * Writes Part B into the ticket's LLD and returns the file's path from the project root.
 * An LLD that exists keeps everything outside Part B. One that does not exist is made, with the header and a Part A that says
 * no design stage wrote one. `rows` are `{ when, stage, role, file, change }`; `facts` are lines shown above the table.
 */
export function writePartB(project, t, rows, facts, planText) {
  const rel = lldOf(project, t.id), file = path.join(project, rel);
  const table = rows.length
    ? `| When (UTC) | Stage | Role | File | Change, against the last commit | In Part A? |\n|---|---|---|---|---|---|\n${rows.map((r) => `| ${[when(r.when), r.stage, r.role, `\`${r.file}\``, r.change, r.listed].map(cell).join(' | ')} |`).join('\n')}`
    : 'No file was changed.';
  const part = `${START}\n${facts.map((x) => `- ${x}`).join('\n')}\n\n${table}\n${END}`;
  let text;
  if (fs.existsSync(file)) {
    text = fs.readFileSync(file, 'utf8');
    const a = text.indexOf(START), b = text.indexOf(END);
    if (a >= 0 && b > a) text = `${text.slice(0, a)}${part}${text.slice(b + END.length)}`;
    else text = `${text.replace(/\s*$/, '')}\n\n## Part B: change log\n\n${part}\n`;
  } else {
    const plan = planText ? `The plan the user approved, as the orchestrator wrote it:\n\n${planText.trim().split('\n').map((l) => `> ${l}`).join('\n')}` : 'No plan file was found in the run folder.';
    text = `ticket: ${t.id}\ntitle: ${t.title}\nfeatures: [${t.features.join(', ')}]\n\n# ${t.id}: ${t.title}\n\n## Part A: the plan\n\nNo design stage wrote this part: the task took the light path.\n\n${plan}\n\n## Part B: change log\n\n${part}\n`;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return rel;
}

// ---- Part A's file list: what the user approves at the gate, and what a role may then write.

const MARKS = ['new', 'modify', 'delete', 'read-only'];
const NEVER_LISTED = ['.git', '.claude', '.claude-plugin', '.agent-team', 'node_modules'];
/** A path that needs no entry in Part A: a document is each role's own output, and the pack's folder is never a role's. */
export const outsideList = (rel) => !rel || rel.startsWith('..') || rel.startsWith('docs/') || rel.startsWith('.agent-team/');

/**
 * The file list of Part A of a ticket's LLD: `{ file, sha, files: [{ mark, glob }], problems }`, or null when the ticket has no LLD.
 * Read from lines of the form "- new: `path`" (also modify, delete, read-only) between the Part A heading and the next heading.
 * A path may be a pattern (`backend/tests/**`). A path that leaves the project, or reaches a folder no role may write, is a problem.
 */
export function partA(project, id, hash) {
  const rel = lldOf(project, id), file = path.join(project, rel);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8'), lines = text.split('\n'), files = [], problems = [], section = [];
  let inside = false;
  for (const line of lines) {
    if (/^##\s/.test(line)) { inside = /^##\s+Part A\b/i.test(line); continue; }
    if (!inside) continue;
    section.push(line);
    const m = /^\s*[-*]\s*(new|modify|delete|read-only)\s*:\s*`([^`]+)`/i.exec(line);
    if (!m) continue;
    const mark = m[1].toLowerCase(), glob = m[2].trim().replace(/^\.\//, '');
    if (!MARKS.includes(mark)) continue;
    const parts = glob.split('/');
    if (!glob || glob.startsWith('/') || parts.includes('..') || parts.some((p) => NEVER_LISTED.includes(p)) || /[\s\\]/.test(glob)) { problems.push(`\`${glob}\` cannot be approved: it leaves the project, or it reaches a folder no role may write`); continue; }
    files.push({ mark, glob });
  }
  // The hash is of Part A only: the script itself adds Part B to the same file later.
  return { file: rel, sha: hash(section.join('\n').trim()), files, problems };
}
