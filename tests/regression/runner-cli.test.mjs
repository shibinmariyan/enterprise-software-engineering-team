import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { project, STATE_NAMESPACE } from './harness.mjs';

function tree(root) {
  const entries = {};
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name), st = fs.lstatSync(file);
      entries[path.relative(root, file)] = st.isDirectory() ? ['dir', st.mode] : [st.mode, createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
      if (st.isDirectory()) walk(file);
    }
  };
  walk(root);
  return entries;
}

test('help never starts a run or creates project state', () => {
  const f = project();
  f.optOut = false; // Do not let the harness follow `start --help` with allow-unsandboxed.
  const before = tree(f.dir);
  for (const args of [['--help'], ['-h'], ['start', '--help']]) {
    const r = f.run(...args);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Usage: run.mjs/);
    assert.deepEqual(tree(f.dir), before);
  }
});

test('command help preserves active run, approval and integrity bytes without a lock', () => {
  const f = project().start(), before = tree(f.dir), protectedBefore = tree(f.decided);
  // Existing contention must not turn read-only help into a failed/mutating command.
  const lock = f.file('.agent-team/runs/.runner-lock');
  fs.mkdirSync(lock);
  const locked = tree(f.dir);
  for (const cmd of ['reset', 'abort', 'accept', 'prune', 'clear-tamper', 'recover-run', 'recover-stage', 'approve', 'files', 'board']) {
    for (const flag of ['--help', '-h']) {
      const r = f.run(cmd, flag);
      assert.equal(r.code, 0, `${cmd}: ${r.out}`);
      assert.match(r.out, /Usage: run.mjs/);
      assert.deepEqual(tree(f.dir), locked);
      assert.deepEqual(tree(f.decided), protectedBefore);
    }
  }
  fs.rmdirSync(lock);
  assert.deepEqual(tree(f.dir), before);
});

test('reset and abort reject unexpected arguments and preserve normal zero-argument behavior', () => {
  const f = project().start(), before = tree(f.dir), protectedBefore = tree(f.decided);
  for (const cmd of ['reset', 'abort']) {
    for (const arg of ['--unknown', 'unexpected']) {
      const r = f.run(cmd, arg);
      assert.equal(r.code, 64, r.out);
      assert.match(r.out, new RegExp(`Usage: ${cmd}`));
      assert.deepEqual(tree(f.dir), before);
      assert.deepEqual(tree(f.decided), protectedBefore);
    }
  }
  f.must('abort');
  assert.equal(fs.existsSync(f.file(`.agent-team/runs/${STATE_NAMESPACE}/ACTIVE`)), false);
  const broken = project().start(), runDir = broken.runDir;
  broken.must('reset');
  assert.equal(fs.existsSync(runDir), true);
  assert.equal(fs.existsSync(broken.file(`.agent-team/runs/${STATE_NAMESPACE}/ACTIVE`)), false);
});
