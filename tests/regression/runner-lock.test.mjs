import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { project, STATE_NAMESPACE } from './harness.mjs';
import { acquireRunnerLock } from '../../skills/smsai/scripts/runner-lock.mjs';
import { verify } from '../../hooks/protect.mjs';

const lock = f => path.join(f.dir, '.agent-team/runs/.runner-lock');

test('a competing runner refuses before changing run state, approvals or integrity records', () => {
  const f = project().start(), state = path.join(f.runDir, 'run.json');
  const before = fs.readFileSync(state), manifest = fs.readFileSync(path.join(f.decided, 'manifest.json'));
  const release = acquireRunnerLock(f.dir, 'fixture owner');
  try {
    const result = f.run('begin', 'test-plan');
    assert.notEqual(result.code, 0); assert.match(result.out, /Runner project lock already exists/);
    assert.deepEqual(fs.readFileSync(state), before);
    assert.deepEqual(fs.readFileSync(path.join(f.decided, 'manifest.json')), manifest);
    assert.equal(fs.existsSync(path.join(f.decided, 'tampered.json')), false);
  } finally { release(); }
  f.must('begin', 'test-plan');
  assert.equal(fs.existsSync(lock(f)), false);
  assert.equal(verify(f.dir, STATE_NAMESPACE, path.basename(f.runDir)).state, 'ok');
});

test('normal commands and process-exit refusals release the lock after protected bookkeeping', () => {
  const f = project().start();
  f.must('begin', 'test-plan');
  const refused = f.run('begin', 'test-plan');
  assert.notEqual(refused.code, 0); assert.match(refused.out, /already running/);
  assert.equal(fs.existsSync(lock(f)), false);
  f.must('status');
  assert.equal(verify(f.dir, STATE_NAMESPACE, path.basename(f.runDir)).state, 'ok');
  assert.equal(fs.existsSync(lock(f)), false);
});
