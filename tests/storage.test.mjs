import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { writeJsonAtomic } from '../skills/smsai/scripts/storage.mjs';

const fixture = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-storage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, '{"old":true}\n', { mode: 0o640 });
  return { dir, file };
};

test('atomic JSON replacement syncs content before rename and the directory afterward', (t) => {
  const { dir, file } = fixture(t);
  const operations = [];
  const io = { ...fs,
    fsyncSync(fd) { operations.push(fs.fstatSync(fd).isDirectory() ? 'sync directory' : 'sync file'); fs.fsyncSync(fd); },
    renameSync(from, to) { operations.push('rename'); assert.deepEqual(JSON.parse(fs.readFileSync(file)), { old: true }); fs.renameSync(from, to); },
  };
  writeJsonAtomic(file, { complete: true }, { io });
  assert.deepEqual(operations, ['sync file', 'rename', 'sync directory']);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { complete: true });
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('permission, write, file-sync and rename failures preserve the old JSON and remove owned temporary files', (t) => {
  for (const operation of ['accessSync', 'fchmodSync', 'writeFileSync', 'fsyncSync', 'renameSync']) {
    const { dir, file } = fixture(t);
    const failure = Object.assign(new Error(`injected ${operation}`), { code: 'EIO' });
    const io = { ...fs, [operation]() { throw failure; } };
    assert.throws(() => writeJsonAtomic(file, { complete: true }, { io }), error => error === failure);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), { old: true });
    assert.deepEqual(fs.readdirSync(dir), ['state.json']);
  }
});

test('directory sync failure reports an error after a complete replacement, never a partial JSON', (t) => {
  const { dir, file } = fixture(t);
  const io = { ...fs, fsyncSync(fd) { if (fs.fstatSync(fd).isDirectory()) throw new Error('directory sync failed'); fs.fsyncSync(fd); } };
  assert.throws(() => writeJsonAtomic(file, { complete: true }, { io }), /directory sync failed/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { complete: true });
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('atomic storage refuses symlinks and creates private new files', (t) => {
  const { dir, file } = fixture(t);
  const link = path.join(dir, 'link.json');
  fs.symlinkSync(file, link);
  assert.throws(() => writeJsonAtomic(link, { changed: true }), /non-regular/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { old: true });
  const fresh = path.join(dir, 'nested/new.json');
  writeJsonAtomic(fresh, { fresh: true });
  assert.equal(fs.statSync(fresh).mode & 0o777, 0o600);
});

test('atomic replacement and restoration preserve exact requested modes under a restrictive umask', (t) => {
  const { dir, file } = fixture(t);
  fs.chmodSync(file, 0o660);
  const previousMask = process.umask(0o077);
  try {
    writeJsonAtomic(file, { updated: true });
    assert.equal(fs.statSync(file).mode & 0o777, 0o660);
    const restored = path.join(dir, 'restored.json');
    writeJsonAtomic(restored, { restored: true }, { mode: 0o660 });
    assert.equal(fs.statSync(restored).mode & 0o777, 0o660);
    const fresh = path.join(dir, 'private.json');
    writeJsonAtomic(fresh, { private: true });
    assert.equal(fs.statSync(fresh).mode & 0o777, 0o600);
  } finally { process.umask(previousMask); }
});
