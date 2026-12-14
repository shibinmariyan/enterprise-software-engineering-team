import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './storage.mjs';

const same = (a, b) => a.isDirectory() && !a.isSymbolicLink() && a.dev === b.dev && a.ino === b.ino;
const inspect = (file) => { try { return fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
function ownerAt(directory) {
  const file = path.join(directory, 'owner.json');
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 4096) return null;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try { return JSON.parse(fs.readFileSync(fd, 'utf8')); } finally { fs.closeSync(fd); }
  } catch { return null; }
}

// Cooperative single-writer lock for local filesystems. It is not an authority boundary against a same-user child.
// No automatic stale-owner reclamation: an interrupted command may have surviving child processes.
export function acquireRunnerLock(project, command = '') {
  let parent = fs.realpathSync(project);
  for (const name of ['.agent-team', 'runs']) {
    parent = path.join(parent, name);
    try { fs.mkdirSync(parent, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const st = fs.lstatSync(parent);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`Runner lock parent is not a regular directory: ${parent}`);
  }
  const directory = path.join(parent, '.runner-lock');
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    throw Object.assign(new Error(`Runner project lock already exists: ${directory}. Another command may still be running. Wait for it to finish. If it was interrupted, inspect the lock and owner.json and ensure the original command and its child processes have stopped before manual recovery. Do not remove a live lock.`), { code: 'SMSAI_RUNNER_LOCKED' });
  }
  const identity = fs.lstatSync(directory);
  const owner = { version: 1, token: crypto.randomUUID(), pid: process.pid, command, started: new Date().toISOString() };
  try { writeJsonAtomic(path.join(directory, 'owner.json'), owner); }
  catch (e) {
    // Remove only the empty directory or matching owner created by this acquisition.
    try {
      const now = inspect(directory), recorded = ownerAt(directory);
      if (now && same(now, identity) && (!recorded || recorded.token === owner.token)) {
        if (recorded?.token === owner.token) fs.unlinkSync(path.join(directory, 'owner.json'));
        fs.rmdirSync(directory);
      }
    } catch { /* retain ambiguous state; never recursively clean a lock */ }
    throw e;
  }
  let released = false;
  return () => {
    if (released) return true;
    const now = inspect(directory);
    if (!now || !same(now, identity) || ownerAt(directory)?.token !== owner.token) return false;
    fs.unlinkSync(path.join(directory, 'owner.json'));
    fs.rmdirSync(directory);
    released = true;
    return true;
  };
}
