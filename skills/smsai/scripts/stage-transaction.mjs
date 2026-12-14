import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic, writeJsonAtomic } from './storage.mjs';

// Cooperative recovery for stage begin/end and gate approval, under the project runner lock.
// This journal is local mutable evidence, not an approval or a security boundary.
export const JOURNAL = 'stage-transition.json';
const MAX_ENTRIES = 64;
const deletable = relative => /^(handoffs|receipts|inbox)\//.test(relative);
const json = value => `${JSON.stringify(value, null, 2)}\n`;
const present = (file, io) => { try { io.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
export const stageTransitionPending = (dir, { io = fs } = {}) => present(path.join(dir, JOURNAL), io);

function target(dir, relative, io, decisionDir) {
  // Decision paths are virtual: callers supply the current run's external decision root.
  // Journal contents cannot choose an absolute path or another run's decision directory.
  const decision = /^decisions\/approvals\/[a-z0-9-]+\.json$/.test(relative);
  if (!(decision && decisionDir) && !/^(run\.json|(?:snapshots|handoffs|receipts|inbox)\/[a-z0-9-]+\.json)$/.test(relative)) throw new Error('Invalid stage transition path');
  const root = decision ? decisionDir : dir, name = decision ? relative.slice('decisions/'.length) : relative;
  for (const folder of [root, ...(name.includes('/') ? [path.join(root, path.dirname(name))] : [])]) {
    if (!io.lstatSync(folder).isDirectory()) throw new Error(`Non-directory stage transition parent: ${folder}`);
  }
  return path.join(root, name);
}
function image(file, io) {
  if (!present(file, io)) return null;
  const stat = io.lstatSync(file);
  if (!stat.isFile()) throw new Error(`Refusing a non-regular stage transition file: ${file}`);
  io.accessSync(file, fs.constants.W_OK);
  return { text: io.readFileSync(file, 'utf8'), mode: stat.mode & 0o777 };
}
function remove(file, io) {
  io.unlinkSync(file);
  const fd = io.openSync(path.dirname(file), 'r');
  try { io.fsyncSync(fd); } finally { io.closeSync(fd); }
}
function put(file, value, io) {
  if (value === null) { if (present(file, io)) remove(file, io); }
  else writeFileAtomic(file, value.text, { io, mode: value.mode });
}
function validImage(value) {
  return value === null || (value && typeof value.text === 'string' && Number.isInteger(value.mode) && value.mode >= 0 && value.mode <= 0o777);
}
function same(a, b) { return a === null || b === null ? a === b : a.text === b.text && a.mode === b.mode; }
// clear-tamper may acknowledge an interrupted write before the user rolls it back.
// Preserve that acknowledgement; no other run-state changes are allowed in recovery.
function acknowledged(current, candidate, relative) {
  if (relative !== 'run.json' || !current || !candidate || current.mode !== candidate.mode) return false;
  try {
    const a = JSON.parse(current.text), b = JSON.parse(candidate.text);
    delete a.tamperCleared; delete b.tamperCleared;
    return JSON.stringify(a) === JSON.stringify(b);
  } catch { return false; }
}

export function rollbackStageTransition(dir, { io = fs, decisionDir } = {}) {
  const journalFile = path.join(dir, JOURNAL);
  const stored = image(journalFile, io);
  if (!stored) throw new Error('No stage transition is pending');
  const journal = JSON.parse(stored.text);
  if (journal.version !== 1 || !Array.isArray(journal.entries) || journal.entries.length < 2 || journal.entries.length > MAX_ENTRIES || journal.entries.at(-1).path !== 'run.json') throw new Error('Invalid stage transition journal');
  const seen = new Set();
  const entries = journal.entries.map(entry => {
    if (!entry || seen.has(entry.path) || !validImage(entry.before) || !validImage(entry.after) || (entry.after === null && !deletable(entry.path)) || (entry.path === 'run.json' && entry.before === null)) throw new Error('Invalid stage transition entry');
    seen.add(entry.path);
    const file = target(dir, entry.path, io, decisionDir), current = image(file, io);
    if (![entry.before, entry.after].some(candidate => same(current, candidate) || acknowledged(current, candidate, entry.path))) throw new Error(`Stage recovery refused: ${entry.path} differs from both recorded versions`);
    let before = entry.before;
    if (entry.path === 'run.json' && before && current) {
      const restored = JSON.parse(before.text), live = JSON.parse(current.text);
      if (live.tamperCleared) restored.tamperCleared = live.tamperCleared;
      before = { ...before, text: json(restored) };
    }
    return { file, before };
  });
  // Validate every path and version before restoring anything. Retain the journal on failure.
  for (const entry of entries) put(entry.file, entry.before, io);
  remove(journalFile, io);
}

export function completeStageTransaction(dir, writes, { io = fs, decisionDir } = {}) {
  if (stageTransitionPending(dir, { io })) throw new Error('Stage transition pending; inspect it and run recover-stage');
  if (!Array.isArray(writes) || writes.length < 2 || writes.length > MAX_ENTRIES || writes.at(-1).path !== 'run.json') throw new Error('Stage transition must save run.json last');
  const seen = new Set();
  const entries = writes.map(entry => {
    if (seen.has(entry.path) || (typeof entry.text !== 'string' && !(entry.text === null && deletable(entry.path)))) throw new Error('Invalid stage transition write');
    seen.add(entry.path);
    const file = target(dir, entry.path, io, decisionDir);
    let before;
    try { before = image(file, io); }
    catch (error) {
      if (error && typeof error === 'object' && !error.op) { error.op = 'write'; error.file = file; }
      throw error;
    }
    if (entry.path === 'run.json' && before === null) throw new Error('Stage transition requires existing run state');
    return { path: entry.path, before, after: entry.text === null ? null : { text: entry.text, mode: before?.mode ?? 0o600 } };
  });
  writeJsonAtomic(path.join(dir, JOURNAL), { version: 1, entries }, { io });
  try {
    for (const entry of entries) put(target(dir, entry.path, io, decisionDir), entry.after, io);
  } catch (error) {
    try { rollbackStageTransition(dir, { io, decisionDir }); }
    catch (recovery) { throw new Error(`${error.message}; rollback incomplete: ${recovery.message}. Inspect the journal and run recover-stage.`, { cause: error }); }
    throw error;
  }
  // Completion is committed only after all replacements have been synced.
  remove(path.join(dir, JOURNAL), io);
}
