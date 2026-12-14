import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Atomically replace one regular file. This does not make multiple files a transaction.
// Directory fsync errors propagate: callers must not report durability when sync failed.
export function writeFileAtomic(file, value, { io = fs, mode = 0o600 } = {}) {
  const directory = path.dirname(file);
  io.mkdirSync(directory, { recursive: true });
  try {
    const previous = io.lstatSync(file);
    if (!previous.isFile()) throw new Error(`Refusing to replace a non-regular file: ${file}`);
    // Atomic rename must not silently bypass an existing file's write permissions.
    io.accessSync(file, fs.constants.W_OK);
    mode = previous.mode & 0o777;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let descriptor, directoryDescriptor, created = false;
  try {
    directoryDescriptor = io.openSync(directory, 'r');
    descriptor = io.openSync(temporary, 'wx', mode);
    created = true;
    // open() applies the process umask, including when recreating a deleted file.
    io.fchmodSync(descriptor, mode);
    io.writeFileSync(descriptor, value);
    io.fsyncSync(descriptor);
    io.closeSync(descriptor);
    descriptor = undefined;
    io.renameSync(temporary, file);
    created = false;
    io.fsyncSync(directoryDescriptor);
  } finally {
    // Preserve the original write/sync error if closing or cleanup also fails.
    if (descriptor !== undefined) { try { io.closeSync(descriptor); } catch { /* best effort */ } }
    if (directoryDescriptor !== undefined) { try { io.closeSync(directoryDescriptor); } catch { /* best effort */ } }
    if (created) { try { io.unlinkSync(temporary); } catch { /* retain on cleanup failure */ } }
  }
}

export const writeJsonAtomic = (file, value, options) => writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
