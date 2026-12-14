import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic, writeJsonAtomic } from './storage.mjs';

// A cooperative crash journal for exactly two project files. Not an authority boundary.
const name = 'lifecycle-transition.json';
const idPattern = /^[A-Za-z0-9-]+$/;
function regular(file) {
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error(`Unsafe lifecycle file: ${file}`);
    return fs.readFileSync(file, 'utf8');
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function directory(dir) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Unsafe lifecycle directory: ${dir}`);
}
function files(root, id) {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('Invalid lifecycle run id.');
  directory(root); directory(path.join(root, id));
  return [path.join(root, id, 'run.json'), path.join(root, 'ACTIVE')];
}
function syncRemove(file) {
  fs.rmSync(file, { force: true });
  const fd = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function apply(file, value) {
  if (value === null) syncRemove(file); else writeFileAtomic(file, value);
}
export function lifecyclePending(root) {
  try { fs.lstatSync(path.join(root, name)); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
export function readLifecycle(root) {
  const raw = regular(path.join(root, name));
  if (raw === null) throw new Error('No lifecycle transition is pending.');
  const j = JSON.parse(raw);
  if (j.version !== 1 || !['forward', 'rollback'].includes(j.phase) || !idPattern.test(j.id || '') || !['start', 'accept', 'abort'].includes(j.operation)
      || !Array.isArray(j.before) || !Array.isArray(j.after) || j.before.length !== 2 || j.after.length !== 2
      || ![...j.before, ...j.after].every(x => x === null || typeof x === 'string')) throw new Error('Invalid lifecycle journal.');
  const state = value => {
    const s = JSON.parse(value);
    if (s.id !== j.id) throw new Error('Lifecycle state belongs to another run.');
    return s;
  };
  const after = state(j.after[0]);
  if (j.operation === 'start') {
    if (j.before.some(x => x !== null) || j.after[1] !== `${j.id}\n` || after.status !== 'active') throw new Error('Invalid start journal.');
  } else {
    if (state(j.before[0]).status !== 'active' || j.before[1] !== `${j.id}\n` || j.after[1] !== null
        || after.status !== (j.operation === 'accept' ? 'accepted' : 'aborted')) throw new Error('Invalid terminal journal.');
  }
  const targets = files(root, j.id);
  const now = targets.map(regular);
  if (now.some((x, i) => x !== j.before[i] && x !== j.after[i])) throw new Error('Lifecycle file matches neither recorded version; inspect before recovery.');
  return { ...j, targets, now };
}
export function publishLifecycle(root, operation, state) {
  if (lifecyclePending(root)) throw new Error('A lifecycle transition is already pending; run recover-run in your own terminal.');
  const targets = files(root, state.id);
  const j = { version: 1, phase: 'forward', operation, id: state.id, before: targets.map(regular), after: [`${JSON.stringify(state, null, 2)}\n`, operation === 'start' ? `${state.id}\n` : null] };
  // Validate the typed contract before publishing any project state.
  writeJsonAtomic(path.join(root, name), j);
  const checked = readLifecycle(root);
  checked.targets.forEach((file, i) => apply(file, checked.after[i]));
  // Retain the journal until the external active note has been mirrored.
}
export function finishLifecycle(root, mirror) {
  const j = readLifecycle(root);
  if (j.phase !== 'forward') throw new Error('Lifecycle rollback has begun; forward completion is refused.');
  if (j.now.some((x, i) => x !== j.after[i])) throw new Error('Lifecycle publication is incomplete; recover-run is required.');
  if (!mirror(j.operation === 'start' ? j.id : null, j)) return false;
  syncRemove(path.join(root, name));
  return true;
}
export function rollbackLifecycle(root, mirror) {
  const j = readLifecycle(root);
  const { version, operation, id, before, after } = j;
  // A delayed original PostToolUse must never reverse an explicit recovery decision.
  writeJsonAtomic(path.join(root, name), { version, operation, id, before, after, phase: 'rollback' });
  // Explicit recovery always restores the old state. Acceptance must be checked again.
  if (!mirror(j.operation === 'start' ? null : j.id, j)) throw new Error('External active note could not be restored; recover-run must run outside the sandbox.');
  j.targets.forEach((file, i) => apply(file, j.before[i]));
  syncRemove(path.join(root, name));
  return j;
}
