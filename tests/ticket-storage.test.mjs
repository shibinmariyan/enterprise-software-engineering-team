import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { record, stateOf, events, rebuild, trackerFile } from '../skills/smsai/scripts/tickets.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-ticket-storage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  record(dir, 'EXP-7', { to: 'NEW', set: { title: 'Approval limit' } });
  const file = path.join(dir, '.agent-team/records/tickets/EXP-7/status.jsonl');
  return { dir, file, prior: fs.readFileSync(file, 'utf8') };
}

for (const boundary of ['partial write', 'file sync', 'rename']) {
  test(`ticket ${boundary} failure preserves all committed events and permits retry`, t => {
    const { dir, file, prior } = fixture(t);
    let failed = false;
    const io = { ...fs,
      writeFileSync(fd, value) {
        if (boundary === 'partial write' && !failed) { failed = true; fs.writeSync(fd, value.slice(0, 13)); throw new Error('partial write'); }
        fs.writeFileSync(fd, value);
      },
      fsyncSync(fd) {
        if (boundary === 'file sync' && !failed && !fs.fstatSync(fd).isDirectory()) { failed = true; throw new Error('file sync'); }
        fs.fsyncSync(fd);
      },
      renameSync(a,b) {
        if (boundary === 'rename' && !failed) { failed = true; throw new Error('rename'); }
        fs.renameSync(a,b);
      },
    };
    assert.throws(() => record(dir, 'EXP-7', { to: 'IN_DEV' }, { io }), new RegExp(boundary));
    assert.equal(fs.readFileSync(file, 'utf8'), prior);
    assert.equal(stateOf(dir, 'EXP-7').status, 'NEW');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['status.jsonl']);
    record(dir, 'EXP-7', { to: 'IN_DEV' });
    assert.equal(stateOf(dir, 'EXP-7').status, 'IN_DEV');
    assert.equal(events(dir, 'EXP-7').length, 2);
  });
}

test('a post-rename sync failure retains a complete event and a rebuildable tracker', t => {
  const { dir, file } = fixture(t);
  const io = { ...fs, fsyncSync(fd) { if (fs.fstatSync(fd).isDirectory()) throw new Error('directory sync'); fs.fsyncSync(fd); } };
  assert.throws(() => record(dir, 'EXP-7', { to: 'IN_DEV' }, { io }), /directory sync/);
  assert.equal(stateOf(dir, 'EXP-7').status, 'IN_DEV');
  assert.equal(events(dir, 'EXP-7').length, 2);
  assert.ok(fs.readFileSync(file, 'utf8').endsWith('\n'));
  rebuild(dir); assert.match(fs.readFileSync(trackerFile(dir), 'utf8'), /IN_DEV/);
});

test('a legacy valid log without its last newline is extended as separate events', t => {
  const { dir, file, prior } = fixture(t);
  fs.writeFileSync(file, prior.trimEnd());
  record(dir, 'EXP-7', { to: 'IN_DEV' });
  assert.equal(events(dir, 'EXP-7').length, 2);
  assert.equal(stateOf(dir, 'EXP-7').status, 'IN_DEV');
});

test('a damaged ticket log is preserved and refused rather than rewritten', t => {
  const { dir, file, prior } = fixture(t);
  const damaged = prior + '{"to":'; fs.writeFileSync(file, damaged);
  assert.throws(() => record(dir, 'EXP-7', { to: 'IN_DEV' }), /not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), damaged);
});
