// Controller attempt journal. Existing attempts require explicit recovery;
// this module never reconstructs authority from child-supplied evidence.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const syncDirectory = directory => {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
};
const writeOnce = (file, value) => {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  syncDirectory(path.dirname(file));
};

export function openAttempt(authority, assignment, checkpoint = () => {}) {
  if (!path.isAbsolute(authority) || fs.realpathSync(authority) !== authority) throw Error('unsafe authority path');
  const parent = fs.lstatSync(authority);
  if (!parent.isDirectory() || parent.uid !== process.geteuid() || (parent.mode & 0o077)) throw Error('authority must be controller-owned and private');
  for (const key of ['run', 'stage', 'attempt']) {
    if (typeof assignment?.[key] !== 'string' || !assignment[key] || assignment[key].length > 256) throw Error('invalid assignment identity');
  }
  // Scope changes must not create a fresh slot for the same attempt identity.
  const key = digest(JSON.stringify([assignment.run, assignment.stage, assignment.attempt]));
  const directory = path.join(authority, 'attempt-' + key);
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('existing controller attempt; explicit recovery required');
    throw error;
  }
  syncDirectory(authority);
  checkpoint('reserved');
  writeOnce(path.join(directory, 'assignment.json'), { version: 1, assignment });
  checkpoint('assigned');
  let blocked = false;
  const claimed = new Set(), settled = new Set();
  const tokenFor = id => {
    if (typeof id !== 'string' || !id || id.length > 256) throw Error('invalid native call identity');
    return digest(id);
  };
  const protect = action => {
    if (blocked) throw Error('controller attempt requires recovery');
    try { return action(); }
    catch (error) { blocked = true; throw error; }
  };
  return {
    directory,
    claim(id, binding) {
      return protect(() => {
        const token = tokenFor(id);
        writeOnce(path.join(directory, token + '.claim.json'), { version: 1, id, binding });
        claimed.add(token);
        checkpoint('claimed');
      });
    },
    settle(id, effect) {
      return protect(() => {
        const token = tokenFor(id);
        if (!claimed.has(token) || settled.has(token)) throw Error('unclaimed or duplicate completion');
        writeOnce(path.join(directory, token + '.done.json'), { version: 1, id, effect });
        settled.add(token);
        checkpoint('settled');
      });
    },
    block(reason) {
      blocked = true;
      writeOnce(path.join(directory, 'blocked.json'), { version: 1, reason });
    },
    ready() { return !blocked && claimed.size === settled.size; },
  };
}
