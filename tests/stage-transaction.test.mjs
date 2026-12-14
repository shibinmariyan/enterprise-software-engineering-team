import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { completeStageTransaction, rollbackStageTransition, stageTransitionPending, JOURNAL } from '../skills/smsai/scripts/stage-transaction.mjs';

const text = value => `${JSON.stringify(value, null, 2)}\n`;
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-transition-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['snapshots', 'handoffs', 'receipts', 'inbox']) fs.mkdirSync(path.join(dir, name));
  fs.writeFileSync(path.join(dir, 'snapshots/last.json'), text({ old: true }), { mode: 0o640 });
  fs.writeFileSync(path.join(dir, 'run.json'), text({ stages: { qa: { status: 'running' } } }), { mode: 0o600 });
  const writes = [
    { path: 'snapshots/last.json', text: text({ new: true }) },
    { path: 'handoffs/qa.json', text: text({ verdict: 'pass' }) },
    { path: 'receipts/qa.json', text: text({ attemptId: 'qa:1' }) },
    { path: 'run.json', text: text({ stages: { qa: { status: 'done' } } }) },
  ];
  return { dir, writes };
}
function original(dir) {
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'snapshots/last.json'))), { old: true });
  assert.equal(fs.statSync(path.join(dir, 'snapshots/last.json')).mode & 0o777, 0o640);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'run.json'))).stages.qa.status, 'running');
  assert.equal(fs.existsSync(path.join(dir, 'receipts/qa.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'handoffs/qa.json')), false);
}
function interrupt(dir, writes, at) {
  const module = new URL('../skills/smsai/scripts/stage-transaction.mjs', import.meta.url).href;
  const source = `import fs from 'node:fs'; import { completeStageTransaction } from ${JSON.stringify(module)};
    const io = { ...fs, renameSync(a,b) { fs.renameSync(a,b); if(b === ${JSON.stringify(path.join(dir, at))}) process.kill(process.pid, 'SIGKILL'); }, unlinkSync(file) { fs.unlinkSync(file); if(file === ${JSON.stringify(path.join(dir, at))}) process.kill(process.pid, 'SIGKILL'); } };
    completeStageTransaction(${JSON.stringify(dir)}, ${JSON.stringify(writes)}, {io});`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.error, undefined);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  assert.equal(stageTransitionPending(dir), true);
}

test('completion syncs the journal before evidence and saves state last', t => {
  const { dir, writes } = fixture(t), order = [];
  const io = { ...fs, renameSync(a, b) { order.push(path.relative(dir, b)); fs.renameSync(a, b); } };
  completeStageTransaction(dir, writes, { io });
  assert.deepEqual(order, [JOURNAL, ...writes.map(w => w.path)]);
  for (const w of writes) assert.equal(fs.readFileSync(path.join(dir, w.path), 'utf8'), w.text);
  assert.equal(stageTransitionPending(dir), false);
});

test('all destinations are checked before changing any evidence', t => {
  const { dir, writes } = fixture(t);
  fs.mkdirSync(path.join(dir, 'receipts/qa.json'));
  assert.throws(() => completeStageTransaction(dir, writes), /non-regular/);
  assert.equal(stageTransitionPending(dir), false);
  fs.rmdirSync(path.join(dir, 'receipts/qa.json'));
  original(dir);
});

test('a replacement failure rolls back the snapshot and newly created handoff', t => {
  const { dir, writes } = fixture(t); let failed = false;
  const io = { ...fs, renameSync(a, b) {
    if (!failed && b === path.join(dir, 'receipts/qa.json')) { failed = true; throw new Error('receipt fault'); }
    fs.renameSync(a, b);
  } };
  assert.throws(() => completeStageTransaction(dir, writes, { io }), /receipt fault/);
  original(dir); assert.equal(stageTransitionPending(dir), false);
});

test('a post-rename sync failure restores both complete versions safely', t => {
  const { dir, writes } = fixture(t); let renamed = false, failed = false;
  const io = { ...fs,
    renameSync(a,b) { fs.renameSync(a,b); if (b === path.join(dir, 'receipts/qa.json')) renamed = true; },
    fsyncSync(fd) { if (renamed && !failed && fs.fstatSync(fd).isDirectory()) { failed = true; throw new Error('directory sync fault'); } fs.fsyncSync(fd); },
  };
  assert.throws(() => completeStageTransaction(dir, writes, { io }), /directory sync fault/);
  original(dir); assert.equal(stageTransitionPending(dir), false);
});

test('failed rollback retains the journal and blocks another completion until recovered', t => {
  const { dir, writes } = fixture(t); let failed = false;
  const io = { ...fs, renameSync(a,b) {
    if (b === path.join(dir, 'receipts/qa.json')) { failed = true; throw new Error('receipt fault'); }
    if (failed && b === path.join(dir, 'snapshots/last.json')) throw new Error('rollback fault');
    fs.renameSync(a,b);
  } };
  assert.throws(() => completeStageTransaction(dir, writes, {io}), /rollback incomplete/);
  assert.equal(stageTransitionPending(dir), true);
  assert.throws(() => completeStageTransaction(dir, writes), /pending/);
  rollbackStageTransition(dir); original(dir);
  completeStageTransaction(dir, writes);
  assert.equal(stageTransitionPending(dir), false);
});

for (const at of ['snapshots/last.json', 'handoffs/qa.json', 'receipts/qa.json', 'run.json']) {
  test(`a killed process after ${at} remains recoverable without claiming completion`, t => {
    const { dir, writes } = fixture(t);
    interrupt(dir, writes, at);
    rollbackStageTransition(dir); original(dir);
    assert.equal(stageTransitionPending(dir), false);
    completeStageTransaction(dir, writes);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'receipts/qa.json'))).attemptId, 'qa:1');
  });
}

test('recovery validates every version before writes and preserves tamper acknowledgements', t => {
  const { dir, writes } = fixture(t);
  interrupt(dir, writes, 'run.json');
  const runFile = path.join(dir, 'run.json');
  const state = JSON.parse(fs.readFileSync(runFile));
  state.tamperCleared = [{ files: ['run.json'], time: 'acknowledged' }];
  fs.writeFileSync(runFile, text(state));
  fs.writeFileSync(path.join(dir, 'receipts/qa.json'), text({ unknown: true }));
  assert.throws(() => rollbackStageTransition(dir), /differs from both/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'snapshots/last.json'))), { new: true });
  fs.writeFileSync(path.join(dir, 'receipts/qa.json'), writes[2].text);
  rollbackStageTransition(dir); original(dir);
  assert.deepEqual(JSON.parse(fs.readFileSync(runFile)).tamperCleared, state.tamperCleared);
});

test('symlink destinations and journal paths outside the allowed files are refused', t => {
  const { dir, writes } = fixture(t);
  fs.symlinkSync(path.join(dir, 'run.json'), path.join(dir, 'handoffs/qa.json'));
  assert.throws(() => completeStageTransaction(dir, writes), /non-regular/);
  fs.unlinkSync(path.join(dir, 'handoffs/qa.json'));
  fs.writeFileSync(path.join(dir, JOURNAL), text({ version: 1, entries: [
    { path: '../outside.json', before: null, after: { text: '{}', mode: 0o600 } },
    { path: 'run.json', before: null, after: { text: '{}', mode: 0o600 } },
  ] }));
  assert.throws(() => rollbackStageTransition(dir), /Invalid stage transition path/);
  assert.equal(stageTransitionPending(dir), true); original(dir);
});

function beginFixture(t) {
  const { dir } = fixture(t);
  const prior = {
    'receipts/backend.json': { attemptId: 'backend:1' },
    'receipts/qa.json': { attemptId: 'qa:1' },
    'handoffs/backend.json': { changed: ['backend/a.js'] },
    'inbox/backend.json': { changed: ['backend/a.js'] },
    'snapshots/backend.json': { previous: true },
    'run.json': { stages: { backend: { status: 'done' }, qa: { status: 'done' } } },
  };
  for (const [file, data] of Object.entries(prior)) fs.writeFileSync(path.join(dir, file), text(data), { mode: 0o640 });
  const writes = [
    ...Object.keys(prior).slice(0, 4).map(file => ({ path: file, text: null })),
    { path: 'snapshots/backend.json', text: text({ new: true }) },
    { path: 'run.json', text: text({ stages: { backend: { status: 'running' }, qa: { status: 'stale' } } }) },
  ];
  return { dir, prior, writes };
}
for (const at of ['receipts/backend.json', 'receipts/qa.json', 'handoffs/backend.json', 'inbox/backend.json', 'snapshots/backend.json', 'run.json']) {
  test(`interrupted stage begin after ${at} restores all invalidated evidence`, t => {
    const { dir, prior, writes } = beginFixture(t);
    interrupt(dir, writes, at);
    rollbackStageTransition(dir);
    for (const [file, data] of Object.entries(prior)) assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), text(data));
    assert.equal(fs.statSync(path.join(dir, 'receipts/qa.json')).mode & 0o777, 0o640);
    assert.equal(stageTransitionPending(dir), false);
    completeStageTransaction(dir, writes);
    for (const w of writes.slice(0, 4)) assert.equal(fs.existsSync(path.join(dir, w.path)), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'run.json'))).stages.qa.status, 'stale');
  });
}

test('a sync failure after deleting a receipt restores that receipt and its original mode', t => {
  const { dir, prior, writes } = beginFixture(t); let deleted = false, failed = false;
  const io = { ...fs,
    unlinkSync(file) { fs.unlinkSync(file); if (file === path.join(dir, 'receipts/qa.json')) deleted = true; },
    fsyncSync(fd) { if (deleted && !failed && fs.fstatSync(fd).isDirectory()) { failed = true; throw new Error('deletion sync fault'); } fs.fsyncSync(fd); },
  };
  assert.throws(() => completeStageTransaction(dir, writes, { io }), /deletion sync fault/);
  for (const [file, data] of Object.entries(prior)) assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), text(data));
  assert.equal(fs.statSync(path.join(dir, 'receipts/qa.json')).mode & 0o777, 0o640);
  assert.equal(stageTransitionPending(dir), false);
});

test('stage transactions cannot delete run state or snapshots', t => {
  const { dir } = fixture(t);
  for (const file of ['run.json', 'snapshots/last.json']) {
    const writes = [{ path: 'receipts/qa.json', text: null }, { path: file, text: null }];
    if (file !== 'run.json') writes.push({ path: 'run.json', text: '{}' });
    assert.throws(() => completeStageTransaction(dir, writes), /Invalid stage transition write/);
    assert.equal(stageTransitionPending(dir), false);
  }
  original(dir);
});

for (const at of ['approval', 'state']) {
  test(`a killed approval transaction after ${at} restores external approval and run state`, t => {
    const { dir } = fixture(t);
    const decisionDir = path.join(dir, 'external');
    fs.mkdirSync(path.join(decisionDir, 'approvals'), { recursive: true });
    const approval = path.join(decisionDir, 'approvals/plan.json');
    const prior = text({ gate: 'plan', approvals: [{ by: 'Earlier user' }] });
    fs.writeFileSync(approval, prior, { mode: 0o640 });
    const writes = [{ path: 'decisions/approvals/plan.json', text: text({ gate: 'plan', approvals: [{ by: 'Sam' }] }) }, { path: 'run.json', text: text({ approvedFiles: { files: ['backend/a.js'] } }) }];
    const module = new URL('../skills/smsai/scripts/stage-transaction.mjs', import.meta.url).href;
    const stop = at === 'approval' ? approval : path.join(dir, 'run.json');
    const source = `import fs from 'node:fs'; import { completeStageTransaction } from ${JSON.stringify(module)};
      const io = { ...fs, renameSync(a,b) { fs.renameSync(a,b); if(b === ${JSON.stringify(stop)}) process.kill(process.pid, 'SIGKILL'); } };
      completeStageTransaction(${JSON.stringify(dir)}, ${JSON.stringify(writes)}, {io, decisionDir:${JSON.stringify(decisionDir)}});`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', timeout: 10000 });
    assert.equal(child.error, undefined); assert.equal(child.signal, 'SIGKILL', child.stderr);
    assert.throws(() => rollbackStageTransition(dir), /Invalid stage transition path/);
    rollbackStageTransition(dir, { decisionDir });
    assert.equal(fs.readFileSync(approval, 'utf8'), prior);
    assert.equal(fs.statSync(approval).mode & 0o777, 0o640);
    original(dir);
  });
}

test('approval preflight rejects redirected roots, approval symlinks and traversal without publishing', t => {
  const { dir } = fixture(t), external = path.join(dir, 'external'), linked = path.join(dir, 'linked');
  fs.mkdirSync(path.join(external, 'approvals'), { recursive: true });
  fs.symlinkSync(external, linked);
  const writes = [{ path: 'decisions/approvals/plan.json', text: '{}' }, { path: 'run.json', text: '{}' }];
  assert.throws(() => completeStageTransaction(dir, writes, { decisionDir: linked }), /Non-directory/);
  fs.symlinkSync(path.join(dir, 'run.json'), path.join(external, 'approvals/plan.json'));
  assert.throws(() => completeStageTransaction(dir, writes, { decisionDir: external }), /non-regular/);
  writes[0].path = 'decisions/approvals/../../run.json';
  assert.throws(() => completeStageTransaction(dir, writes, { decisionDir: external }), /Invalid stage transition path/);
  original(dir); assert.equal(stageTransitionPending(dir), false);
});

test('a run-state failure rolls back a newly created approval before retry', t => {
  const { dir } = fixture(t), decisionDir = path.join(dir, 'external');
  fs.mkdirSync(path.join(decisionDir, 'approvals'), { recursive: true });
  const writes = [{ path: 'decisions/approvals/plan.json', text: '{}' }, { path: 'run.json', text: '{}' }];
  let failed = false;
  const io = { ...fs, renameSync(a,b) { if (!failed && b === path.join(dir, 'run.json')) { failed = true; throw new Error('state fault'); } fs.renameSync(a,b); } };
  assert.throws(() => completeStageTransaction(dir, writes, { io, decisionDir }), /state fault/);
  assert.equal(fs.existsSync(path.join(decisionDir, 'approvals/plan.json')), false);
  original(dir); assert.equal(stageTransitionPending(dir), false);
  completeStageTransaction(dir, writes, { decisionDir });
  assert.equal(fs.existsSync(path.join(decisionDir, 'approvals/plan.json')), true);
});
