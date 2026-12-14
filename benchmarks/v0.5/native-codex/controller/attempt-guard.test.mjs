import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { openAttempt } from './attempt-guard.mjs';

const assignment = { run: 'synthetic-run', stage: 'backend', attempt: 'backend:1', approvedFiles: ['source.txt'] };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-codex-guard-'));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const moduleUrl = new URL('./attempt-guard.mjs', import.meta.url).href;

for (const boundary of ['reserved', 'assigned', 'claimed', 'effect', 'settled']) {
  test(`real SIGKILL at ${boundary} blocks restart without repeating an effect`, t => {
    const root = fixture(t);
    const worker = `
      import fs from 'node:fs';
      import { openAttempt } from ${JSON.stringify(moduleUrl)};
      const checkpoint = name => { if (name === ${JSON.stringify(boundary)}) process.kill(process.pid, 'SIGKILL'); };
      const guard = openAttempt(${JSON.stringify(root)}, ${JSON.stringify(assignment)}, checkpoint);
      guard.claim('native-call', { agent: 'native-herbie', revision: 'synthetic' });
      fs.appendFileSync(${JSON.stringify(path.join(root, 'effect.txt'))}, ${JSON.stringify('one effect\n')});
      checkpoint('effect');
      guard.settle('native-call', { acknowledged: true });
    `;
    const killed = spawnSync(process.execPath, ['--input-type=module', '-e', worker], { encoding: 'utf8', timeout: 10000 });
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    const before = fs.existsSync(path.join(root, 'effect.txt')) ? fs.readFileSync(path.join(root, 'effect.txt'), 'utf8') : '';
    assert.equal(before, ['effect', 'settled'].includes(boundary) ? 'one effect\n' : '');
    assert.throws(() => openAttempt(root, assignment), /explicit recovery required/);
    assert.throws(() => openAttempt(root, { ...assignment, approvedFiles: ['different.txt'] }), /explicit recovery required/);
    assert.equal(fs.existsSync(path.join(root, 'effect.txt')) ? fs.readFileSync(path.join(root, 'effect.txt'), 'utf8') : '', before);
  });
}

test('duplicate calls latch refusal and cannot overwrite persisted claim', t => {
  const guard = openAttempt(fixture(t), assignment);
  guard.claim('native-call', { agent: 'herbie' });
  assert.equal(guard.ready(), false);
  guard.settle('native-call', { acknowledged: true });
  assert.equal(guard.ready(), true);
  const claims = fs.readdirSync(guard.directory).filter(name => name.endsWith('.claim.json'));
  const before = fs.readFileSync(path.join(guard.directory, claims[0]));
  assert.throws(() => guard.claim('native-call', { agent: 'impostor' }), /EEXIST/);
  assert.equal(guard.ready(), false);
  assert.deepEqual(fs.readFileSync(path.join(guard.directory, claims[0])), before);
  assert.throws(() => guard.claim('new-call', {}), /requires recovery/);
});

test('unknown completion and explicit failure both prevent acceptance', t => {
  const root = fixture(t);
  const first = openAttempt(root, assignment);
  assert.throws(() => first.settle('unknown', {}), /unclaimed/);
  assert.equal(first.ready(), false);
  const second = openAttempt(root, { ...assignment, attempt: 'backend:2' });
  second.claim('native-call', {});
  second.block('synthetic post failure');
  assert.equal(second.ready(), false);
  assert.throws(() => second.settle('native-call', {}), /requires recovery/);
  assert.equal(fs.statSync(path.join(second.directory, 'blocked.json')).mode & 0o777, 0o600);
});

test('public or symlinked authority is refused before reservation', t => {
  const root = fixture(t);
  const publicDir = path.join(root, 'public'); fs.mkdirSync(publicDir, { mode: 0o755 });
  assert.throws(() => openAttempt(publicDir, assignment), /private/);
  const alias = path.join(root, 'alias'); fs.symlinkSync(root, alias);
  assert.throws(() => openAttempt(alias, assignment), /unsafe authority/);
  assert.deepEqual(fs.readdirSync(publicDir), []);
});

test('two controller processes cannot claim the same attempt concurrently', async t => {
  const root = fixture(t);
  const effectFile = path.join(root, 'effect.txt');
  const worker = `
    import fs from 'node:fs';
    import {openAttempt} from ${JSON.stringify(moduleUrl)};
    try {
      const guard = openAttempt(${JSON.stringify(root)}, ${JSON.stringify(assignment)});
      guard.claim('native-call', {});
      fs.appendFileSync(${JSON.stringify(effectFile)}, 'one effect');
      guard.settle('native-call', {acknowledged:true});
    } catch (error) {
      if (error.message === 'existing controller attempt; explicit recovery required') process.exit(23);
      throw error;
    }
  `;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', worker], { timeout: 10000, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = ''; child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stderr }));
  });
  const outcomes = await Promise.all([run(), run()]);
  assert.deepEqual(outcomes.map(row => row.code).sort((a,b) => a-b), [0, 23], JSON.stringify(outcomes));
  assert.ok(outcomes.every(row => !row.signal && !row.stderr));
  assert.equal(fs.readFileSync(effectFile, 'utf8'), 'one effect');
});
