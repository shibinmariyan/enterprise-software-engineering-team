import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { publishLifecycle, readLifecycle, finishLifecycle, rollbackLifecycle, lifecyclePending } from '../skills/smsai/scripts/lifecycle-transaction.mjs';

const moduleURL = new URL('../skills/smsai/scripts/lifecycle-transaction.mjs', import.meta.url).href;
function fixture(t, operation) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-lifecycle-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'run-123', dir = path.join(root, id);
  fs.mkdirSync(dir);
  const original = JSON.stringify({ id, status: 'active', stages: {} });
  if (operation !== 'start') {
    fs.writeFileSync(path.join(dir, 'run.json'), original);
    fs.writeFileSync(path.join(root, 'ACTIVE'), `${id}\n`);
  }
  return { root, id, original, state: { id, status: operation === 'start' ? 'active' : operation === 'accept' ? 'accepted' : 'aborted', stages: {} } };
}
for (const operation of ['start', 'accept', 'abort']) {
  for (const boundary of ['journal', 'state', 'active', 'mirror']) {
    test(`${operation}: SIGKILL after ${boundary} restores the old state without granting acceptance`, t => {
      const f = fixture(t, operation);
      const target = boundary === 'journal' ? path.join(f.root, 'lifecycle-transition.json') : boundary === 'state' ? path.join(f.root, f.id, 'run.json') : path.join(f.root, 'ACTIVE');
      const code = `import fs from 'node:fs'; import {publishLifecycle, finishLifecycle} from ${JSON.stringify(moduleURL)};
        const rename = fs.renameSync, remove = fs.rmSync;
        const stop = file => { if (${JSON.stringify(boundary)} !== 'mirror' && file === ${JSON.stringify(target)}) process.kill(process.pid, 'SIGKILL'); };
        fs.renameSync = (a,b) => { rename(a,b); stop(b); };
        fs.rmSync = (file, options) => { remove(file,options); stop(file); };
        publishLifecycle(${JSON.stringify(f.root)}, ${JSON.stringify(operation)}, ${JSON.stringify(f.state)});
        finishLifecycle(${JSON.stringify(f.root)}, () => { process.kill(process.pid, 'SIGKILL'); });`;
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10000 });
      assert.equal(child.error, undefined); assert.equal(child.signal, 'SIGKILL', child.stderr);
      assert.equal(lifecyclePending(f.root), true);
      let mirror;
      rollbackLifecycle(f.root, id => { mirror = id; return true; });
      assert.equal(mirror, operation === 'start' ? null : f.id);
      assert.equal(lifecyclePending(f.root), false);
      if (operation === 'start') {
        assert.equal(fs.existsSync(path.join(f.root, 'ACTIVE')), false);
        assert.equal(fs.existsSync(path.join(f.root, f.id, 'run.json')), false);
        assert.equal(fs.existsSync(path.join(f.root, f.id)), true);
      } else {
        assert.equal(fs.readFileSync(path.join(f.root, f.id, 'run.json'), 'utf8'), f.original);
        assert.equal(fs.readFileSync(path.join(f.root, 'ACTIVE'), 'utf8'), `${f.id}\n`);
      }
    });
  }
}
test('sandbox mirror refusal retains the journal for the hook; completion requires exact published bytes', t => {
  const f = fixture(t, 'start'); publishLifecycle(f.root, 'start', f.state);
  assert.equal(finishLifecycle(f.root, () => false), false);
  assert.equal(lifecyclePending(f.root), true);
  assert.equal(finishLifecycle(f.root, id => id === f.id), true);
  assert.equal(lifecyclePending(f.root), false);
});
test('unknown bytes refuse recovery before the mirror or any project write', t => {
  const f = fixture(t, 'accept'); publishLifecycle(f.root, 'accept', f.state);
  const file = path.join(f.root, f.id, 'run.json'); fs.writeFileSync(file, 'unknown');
  let mirrored = false;
  assert.throws(() => rollbackLifecycle(f.root, () => { mirrored = true; return true; }), /neither recorded version/);
  assert.equal(mirrored, false); assert.equal(fs.readFileSync(file, 'utf8'), 'unknown');
  assert.equal(lifecyclePending(f.root), true);
});
test('a delayed completion cannot reverse rollback intent after recovery is killed at the mirror', t => {
  const f = fixture(t, 'accept'); publishLifecycle(f.root, 'accept', f.state);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import {rollbackLifecycle} from ${JSON.stringify(moduleURL)}; rollbackLifecycle(${JSON.stringify(f.root)},()=>process.kill(process.pid,'SIGKILL'));`], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  let mirrored = false;
  assert.throws(() => finishLifecycle(f.root, () => { mirrored = true; return true; }), /rollback has begun/);
  assert.equal(mirrored, false);
  rollbackLifecycle(f.root, () => true);
  assert.equal(fs.readFileSync(path.join(f.root, f.id, 'run.json'), 'utf8'), f.original);
});
test('unsafe journal, run directory and ACTIVE symlinks are refused', t => {
  const f = fixture(t, 'start');
  fs.symlinkSync(path.join(f.root, 'missing'), path.join(f.root, 'ACTIVE'));
  assert.throws(() => publishLifecycle(f.root, 'start', f.state), /Unsafe lifecycle file/);
  fs.unlinkSync(path.join(f.root, 'ACTIVE'));
  fs.rmdirSync(path.join(f.root, f.id)); fs.symlinkSync(f.root, path.join(f.root, f.id));
  assert.throws(() => publishLifecycle(f.root, 'start', f.state), /Unsafe lifecycle directory/);
  fs.symlinkSync(path.join(f.root, 'missing'), path.join(f.root, 'lifecycle-transition.json'));
  assert.equal(lifecyclePending(f.root), true);
  assert.throws(() => readLifecycle(f.root), /Unsafe lifecycle file/);
});
