// Detects a change to the files a role must not change: the run's records, and what git runs at a commit.
// A record of those files is kept outside the project, and the hook and the run script compare the files with it.
// Detected, not prevented: a role that runs code can still make the change; this notices it afterwards and stops the run.
// Without the host's sandbox the record itself is within a role's reach, since the role runs as the same user.
// The hook carries a copy of this file, so that it works when the pack is installed as a plugin.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const FRESH_MS = 10 * 60 * 1000;

/** Where the record of one run is kept: outside the project, under the user's home folder. */
export function stateDir(project, pack, run, stateRoot = process.env.AGENT_TEAM_STATE) {
  let real = project;
  try { real = fs.realpathSync(project); } catch { /* use it as given */ }
  return path.join(stateRoot || path.join(os.homedir(), '.agent-team', 'state'), sha(real).slice(0, 16), pack, run);
}

const entry = (full) => {
  const st = fs.lstatSync(full);
  if (st.isSymbolicLink()) return `link:${fs.readlinkSync(full)}`;
  if (!st.isFile()) return 'other';
  return `${(st.mode & 0o111 ? 'x' : '-')}:${sha(fs.readFileSync(full))}`;
};
function walk(dir, rel, skipTop, out, label) {
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!rel && skipTop.includes(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name, full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, r, skipTop, out, label);
    else { try { out[`${label}${r}`] = entry(full); } catch { out[`${label}${r}`] = 'unreadable'; } }
  }
}

/**
 * The protected files and one line for each. The run folder, all but its log (every hook call appends to the log, and
 * the log has its own chain); `.git/config`; and every file under `.git/hooks/`.
 */
export function manifest(project, pack, run) {
  const out = {};
  walk(path.join(project, '.agent-team', 'runs', pack, run), '', ['log'], out, `.agent-team/runs/${pack}/${run}/`);
  const git = path.join(project, '.git');
  let isDir = false;
  try { isDir = fs.statSync(git).isDirectory(); } catch { /* no repository */ }
  if (isDir) {
    try { out['.git/config'] = entry(path.join(git, 'config')); } catch { out['.git/config'] = 'absent'; }
    walk(path.join(git, 'hooks'), '', [], out, '.git/hooks/');
  } else out['.git'] = 'not a folder here (a worktree, or no repository): git files are not covered';
  return out;
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function tokens(dir) {
  const out = [];
  try {
    for (const name of fs.readdirSync(path.join(dir, 'busy'))) {
      const f = path.join(dir, 'busy', name);
      try { if (Date.now() - fs.statSync(f).mtimeMs < FRESH_MS) out.push({ name, ...(readJson(f) || {}) }); } catch { /* gone */ }
    }
  } catch { /* none */ }
  return out;
}

/**
 * Compares the files with the record. Returns { state, files }:
 *   none      no record exists
 *   busy      a call that may change the files is under way (asked by the hook only), so nothing can be told
 *   tampered  the files differ from the record, or an earlier check found that they did
 *   ok
 * `self` is the run script asking about itself: its own call is one of those under way.
 */
export function verify(project, pack, run, { self = false } = {}) {
  const dir = stateDir(project, pack, run);
  const marked = readJson(path.join(dir, 'tampered.json'));
  if (marked) return { state: 'tampered', files: marked.files || [], marked: true };
  const stored = readJson(path.join(dir, 'manifest.json'));
  if (!stored) return { state: 'none', files: [] };
  const live = tokens(dir);
  if (!self && live.some((t) => t.kind === 'main')) return { state: 'busy', files: [] };
  // A role's inbox file that its own Write call is writing at this moment is expected to differ.
  const expected = new Set(live.filter((t) => t.kind === 'file').map((t) => t.file));
  const now = manifest(project, pack, run);
  const files = [...new Set([...Object.keys(stored), ...Object.keys(now)])].filter((k) => stored[k] !== now[k] && !expected.has(k)).sort();
  return files.length ? { state: 'tampered', files } : { state: 'ok', files: [] };
}

const put = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value)); fs.renameSync(tmp, file); };

/** Records the files as they are now. Returns false when the record cannot be written (inside the sandbox, the hook writes it). */
export function baseline(project, pack, run) {
  try { put(path.join(stateDir(project, pack, run), 'manifest.json'), manifest(project, pack, run)); return true; } catch { return false; }
}
/** Marks the run as tampered, once. The mark stays until the user clears it. */
export function mark(project, pack, run, files, by) {
  const f = path.join(stateDir(project, pack, run), 'tampered.json');
  try { if (!fs.existsSync(f)) put(f, { files, by, time: new Date().toISOString() }); return true; } catch { return false; }
}
export function clear(project, pack, run) {
  fs.rmSync(path.join(stateDir(project, pack, run), 'tampered.json'), { force: true });
  return baseline(project, pack, run);
}
/** A call that is allowed to change the files is starting (`on`) or has ended. Returns the tokens still under way. */
export function busy(project, pack, run, id, on) {
  const dir = stateDir(project, pack, run), f = path.join(dir, 'busy', String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'call');
  try { if (on) put(f, on); else fs.rmSync(f, { force: true }); } catch { /* the record cannot be written here */ }
  return tokens(dir);
}
export const hadToken = (project, pack, run, id) => fs.existsSync(path.join(stateDir(project, pack, run), 'busy', String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'call'));

// The folder outside the project that holds the records of every run of this pack in this project.
export const packDir = (project, pack) => path.dirname(stateDir(project, pack, 'x'));

// ---------- Which run is active, noted outside the project ----------
// The `ACTIVE` file inside the project tells the hook that a run is on, and every process of the team can write there.
// The same fact is noted here, beside the other records kept outside the project. When this note names a run and
// `ACTIVE` is gone or names another, the file was changed by something other than the pack's scripts.
// Without the host's sandbox this note is within a role's reach too. Detected, not prevented.
export function readActive(project, pack) { const v = readJson(path.join(packDir(project, pack), 'active.json')); return v && typeof v.run === 'string' && /^[A-Za-z0-9-]+$/.test(v.run) ? v : null; }
/** Notes the active run. Returns false when the note cannot be written (inside the sandbox, the hook writes it). */
export function setActive(project, pack, run) { try { put(path.join(packDir(project, pack), 'active.json'), { run, time: new Date().toISOString() }); return true; } catch { return false; } }
export function clearActive(project, pack) { try { fs.rmSync(path.join(packDir(project, pack), 'active.json'), { force: true }); return true; } catch { return false; } }
