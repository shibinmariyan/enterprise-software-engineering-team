import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { acquireRunnerLock } from '../skills/smsai/scripts/runner-lock.mjs';

const moduleURL = new URL('../skills/smsai/scripts/runner-lock.mjs', import.meta.url).href;
function fixture(t) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-lock-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  return { project, directory: path.join(project, '.agent-team/runs/.runner-lock') };
}
async function childOwner(t, project) {
  const code = `import { acquireRunnerLock } from ${JSON.stringify(moduleURL)};
const release = acquireRunnerLock(process.argv[1], 'child');
process.on('message', () => { release(); process.exit(0); });
process.send('locked');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, project], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let stderr = ''; child.stderr.on('data', b => { stderr += b; });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const message = once(child, 'message');
  const ended = once(child, 'exit').then(([code, signal]) => { throw new Error(`lock child ended early (${code ?? signal}): ${stderr}`); });
  // Promise.race retains rejection handling for an exit after successful readiness.
  await Promise.race([message, ended]);
  return child;
}

test('one owner excludes other commands and release is idempotent', t => {
  const { project, directory } = fixture(t);
  const release = acquireRunnerLock(project, 'begin');
  const owner = JSON.parse(fs.readFileSync(path.join(directory, 'owner.json')));
  assert.equal(owner.pid, process.pid); assert.equal(owner.command, 'begin');
  assert.equal(fs.statSync(path.join(directory, 'owner.json')).mode & 0o777, 0o600);
  assert.throws(() => acquireRunnerLock(project, 'end'), { code: 'SMSAI_RUNNER_LOCKED' });
  assert.equal(release(), true); assert.equal(release(), true);
  assert.equal(fs.existsSync(directory), false);
  assert.equal(acquireRunnerLock(project, 'end')(), true);
});

test('a real child owner excludes contenders and normal release admits the next owner', { timeout: 10000 }, async t => {
  const { project } = fixture(t), child = await childOwner(t, project);
  assert.throws(() => acquireRunnerLock(project), { code: 'SMSAI_RUNNER_LOCKED' });
  const ended = once(child, 'exit'); child.send('release');
  const [code] = await ended; assert.equal(code, 0);
  assert.equal(acquireRunnerLock(project)(), true);
});

test('killed owners retain a blocking lock, even with an old timestamp', { timeout: 10000 }, async t => {
  const { project, directory } = fixture(t), child = await childOwner(t, project);
  const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended;
  fs.utimesSync(directory, new Date(0), new Date(0));
  const bytes = fs.readFileSync(path.join(directory, 'owner.json'));
  assert.throws(() => acquireRunnerLock(project), { code: 'SMSAI_RUNNER_LOCKED' });
  assert.deepEqual(fs.readFileSync(path.join(directory, 'owner.json')), bytes);
});

test('release refuses changed ownership and never recursively deletes foreign contents', t => {
  const { project, directory } = fixture(t), release = acquireRunnerLock(project);
  fs.writeFileSync(path.join(directory, 'owner.json'), JSON.stringify({ token: 'another owner' }));
  fs.writeFileSync(path.join(directory, 'foreign'), 'retain');
  assert.equal(release(), false);
  assert.equal(fs.readFileSync(path.join(directory, 'foreign'), 'utf8'), 'retain');
});

test('missing and malformed ownership never permit stale-lock reclamation', t => {
  const { project, directory } = fixture(t);
  fs.mkdirSync(directory, { recursive: true });
  for (const bytes of [null, '{']) {
    if (bytes !== null) fs.writeFileSync(path.join(directory, 'owner.json'), bytes);
    assert.throws(() => acquireRunnerLock(project), { code: 'SMSAI_RUNNER_LOCKED' });
    assert.equal(fs.existsSync(directory), true);
  }
});

test('symbolic lock and parent paths are refused without following them', t => {
  for (const targetName of ['.agent-team', '.agent-team/runs', '.agent-team/runs/.runner-lock']) {
    const { project } = fixture(t), target = path.join(project, targetName), outside = path.join(project, 'outside');
    fs.mkdirSync(outside); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.symlinkSync(outside, target);
    assert.throws(() => acquireRunnerLock(project), /lock|directory/);
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.equal(fs.lstatSync(target).isSymbolicLink(), true);
  }
});

test('an owner persistence failure releases only its own empty lock', t => {
  const { project, directory } = fixture(t), sync = fs.fsyncSync;
  try {
    fs.fsyncSync = () => { throw Object.assign(new Error('injected sync failure'), { code: 'EIO' }); };
    assert.throws(() => acquireRunnerLock(project), /injected sync failure/);
  } finally { fs.fsyncSync = sync; }
  assert.equal(fs.existsSync(directory), false);
  assert.equal(acquireRunnerLock(project)(), true);
});
