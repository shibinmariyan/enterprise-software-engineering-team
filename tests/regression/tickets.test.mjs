// The team's ticket records: one status log for each ticket, a tracker generated from those logs, and a board that only reads.
// These tests run the real run script and the real hook against a throwaway project.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { project } from './harness.mjs';
import { SECRETS } from './fixtures/secret-samples.mjs';

const records = (f) => path.join(f.dir, '.agent-team', 'records');
const tracker = (f) => fs.readFileSync(path.join(records(f), 'TRACKER.md'), 'utf8');
const log = (f, id) => fs.readFileSync(path.join(records(f), 'tickets', id, 'status.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const status = (f, id) => log(f, id).at(-1).to;
const rowOf = (f, id) => tracker(f).split('\n').find((l) => l.startsWith(`| ${id} |`)) || '';
/** A hash of every file under the records folder, with its path. */
function fingerprint(f) {
  const h = crypto.createHash('sha256');
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else h.update(p).update(fs.readFileSync(p)); } };
  walk(records(f));
  return h.digest('hex');
}
const MESSAGE = 'Add the approval limit\n\nA claim over the limit needs a second approver.\n\nTicket: EXP-7\n';

test('a ticket is made with the id given, starts as NEW, and appears in the tracker', () => {
  const f = project();
  const r = f.run('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  assert.equal(r.code, 0, r.out);
  assert.equal(status(f, 'EXP-7'), 'NEW');
  assert.match(rowOf(f, 'EXP-7'), /\| EXP-7 \| user \| – \| Approval limit \| – \| – \| NEW \|/);
});

test('the status of a ticket follows its run from the first stage to the accepted run, and nobody types it', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7');
  assert.equal(status(f, 'EXP-7'), 'NEW', 'starting a run does not change the status');

  f.must('begin', 'test-plan');
  assert.equal(status(f, 'EXP-7'), 'DESIGN');
  assert.match(rowOf(f, 'EXP-7'), /\| DESIGN \| karen \|/);
  f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
  f.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
  f.inbox('test-plan');
  f.must('end', 'test-plan');
  assert.equal(status(f, 'EXP-7'), 'PLAN_REVIEW', 'the gate after the stage is not approved yet');
  assert.match(rowOf(f, 'EXP-7'), /\| PLAN_REVIEW \| user \|/);

  f.must('approve', 'plan', '--by', 'Sam');
  assert.equal(status(f, 'EXP-7'), 'PLAN_APPROVED');
  assert.equal(log(f, 'EXP-7').at(-1).by, 'Sam');

  f.must('begin', 'backend');
  assert.equal(status(f, 'EXP-7'), 'IN_DEV');
  assert.match(rowOf(f, 'EXP-7'), /\| IN_DEV \| herbie \|/);
  f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n');
  f.inbox('backend');
  f.must('end', 'backend');
  assert.equal(status(f, 'EXP-7'), 'IN_DEV', 'a stage that ends with no gate and no verdict keeps the status');

  f.stage('security-review');
  assert.equal(status(f, 'EXP-7'), 'IN_REVIEW');
  f.stage('qa');
  assert.equal(status(f, 'EXP-7'), 'IN_QA');

  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  f.must('commit');
  assert.equal(status(f, 'EXP-7'), 'READY_FOR_USER');
  assert.match(rowOf(f, 'EXP-7'), /\| READY_FOR_USER \| user \|/);

  f.must('accept');
  assert.equal(status(f, 'EXP-7'), 'DONE');
  f.must('ticket', 'close', 'EXP-7');
  assert.equal(status(f, 'EXP-7'), 'CLOSED');
  assert.match(tracker(f), /## Closed tickets\n\n\| Ticket[^\n]*\n\|[-|]*\n\| EXP-7 \|/);
  assert.ok(fs.existsSync(path.join(records(f), 'tickets', 'EXP-7', 'status.jsonl')), 'closing keeps the status log');
  assert.ok(log(f, 'EXP-7').every((e) => e.time && e.ticket === 'EXP-7'), 'every event has a time and its ticket');
});

test('a failed verdict sends the ticket back, and the loops are counted from the run', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7').planned().stage('backend');
  f.must('begin', 'security-review');
  f.hook('edith', 'Read', { file_path: f.file('backend/package.json') });
  f.inbox('security-review', { verdict: 'fail', findings: ['S-1: no upper bound'] });
  f.must('end', 'security-review');
  assert.equal(status(f, 'EXP-7'), 'REVIEW_CHANGES');

  f.must('begin', 'backend'); // the fix: the same stage again, with a real change
  assert.equal(status(f, 'EXP-7'), 'IN_DEV');
  f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000, MAX: 5000 };\n');
  f.inbox('backend');
  f.must('end', 'backend');
  f.stage('security-review');
  assert.match(rowOf(f, 'EXP-7'), /\| IN_REVIEW \| [^|]* \| 1 \| 0 \|/, 'one review loop, no QA loop');

  f.must('begin', 'qa');
  f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
  f.inbox('qa', { verdict: 'fail', defects: ['D-1'] });
  f.must('end', 'qa');
  assert.equal(status(f, 'EXP-7'), 'QA_FAILED');
  assert.match(rowOf(f, 'EXP-7'), /\| QA_FAILED \| [^|]* \| 1 \| 1 \|/, 'one review loop and one QA loop');
});

test('a stage that fails its checks keeps the status and leaves an event that says so', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7');
  f.must('begin', 'test-plan');
  const r = f.run('end', 'test-plan'); // no inbox file was written
  assert.notEqual(r.code, 0);
  assert.equal(status(f, 'EXP-7'), 'DESIGN');
  assert.match(log(f, 'EXP-7').at(-1).why, /failed its checks/);
});

test('a stopped run marks the ticket ABORTED, and the ticket may be started again', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7');
  f.must('abort');
  assert.equal(status(f, 'EXP-7'), 'ABORTED');
  f.start('EXP-7');
  f.must('begin', 'test-plan');
  assert.equal(status(f, 'EXP-7'), 'DESIGN');
});

test('a run is not started for a ticket that does not exist, that is finished, or whose log cannot be read', () => {
  const f = project();
  const active = path.join(f.dir, '.agent-team', 'runs', 'enterprise-software-engineering-team', 'ACTIVE');
  let r = f.run('start', '--models', 'sonnet', '--ticket', 'EXP-404');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /There is no ticket "EXP-404"/);
  assert.ok(!fs.existsSync(active), 'no run was started');

  f.must('ticket', 'new', 'EXP-8', '--title', 'Closed', 'before', 'work');
  f.must('ticket', 'close', 'EXP-8');
  r = f.run('start', '--models', 'sonnet', '--ticket', 'EXP-8');
  assert.match(r.out, /is CLOSED/);
  assert.ok(!fs.existsSync(active));

  f.must('ticket', 'new', 'EXP-9', '--title', 'Damaged', 'log');
  fs.appendFileSync(path.join(records(f), 'tickets', 'EXP-9', 'status.jsonl'), 'not json\n');
  r = f.run('start', '--models', 'sonnet', '--ticket', 'EXP-9');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /is not valid JSON/);
  assert.ok(!fs.existsSync(active));
  assert.match(f.must('board').out, /Status log cannot be read: EXP-9/);
});

test('a run started without a ticket makes no records folder', () => {
  const f = project();
  f.start().planned();
  assert.ok(!fs.existsSync(records(f)));
});

test('the tracker is generated: deleting it and building it again gives the same text', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.must('ticket', 'new', 'EXP-8', '--title', 'Receipt', 'size', 'check');
  f.must('ticket', 'set', 'EXP-8', 'priority', 'P1');
  f.start('EXP-7').planned();
  const before = tracker(f);
  fs.rmSync(path.join(records(f), 'TRACKER.md'));
  f.must('board', '--rebuild');
  assert.equal(tracker(f), before);
});

test('a hand edit of the tracker is gone after the next status change', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  fs.appendFileSync(path.join(records(f), 'TRACKER.md'), '| EXP-99 | P1 | Invented | S | DONE | – | 0 | 0 | now |\n');
  f.must('ticket', 'set', 'EXP-7', 'size', 'M');
  assert.doesNotMatch(tracker(f), /EXP-99/);
  assert.match(rowOf(f, 'EXP-7'), /\| EXP-7 \| user \| – \| Approval limit \| – \| M \|/);
});

test('board prints at most 15 lines and changes no file', () => {
  const f = project();
  for (let i = 1; i <= 9; i++) f.must('ticket', 'new', `EXP-${i}`, '--title', 'Ticket', `number-${i}`);
  f.must('ticket', 'move', 'EXP-2', 'BLOCKED', '--why', 'waiting', 'for', 'the', 'vendor');
  f.must('ticket', 'move', 'EXP-3', 'WAITING_FOR_USER');
  f.start('EXP-1').planned();
  const before = fingerprint(f);
  const r = f.must('board');
  assert.equal(fingerprint(f), before, 'board wrote nothing');
  assert.ok(r.out.split('\n').length <= 15, r.out);
  assert.match(r.out, /Waits for the user: EXP-3 \(WAITING_FOR_USER\)/);
  assert.match(r.out, /Blocked or sent back: EXP-2 \(BLOCKED\)/);
  assert.match(r.out, /Not started: EXP-4; EXP-5; EXP-6; EXP-7; EXP-8; and 1 more/);
});

test('with no id given, the id is the date and the title; no counter is used', () => {
  const f = project();
  const day = new Date().toISOString().slice(0, 10);
  assert.match(f.must('ticket', 'new', '--title', 'Login', 'redirect').out, new RegExp(`Ticket ${day}-login-redirect made`));
  assert.match(f.must('ticket', 'new', '--title', 'Receipt', 'upload', 'size').out, new RegExp(`Ticket ${day}-receipt-upload-size made`));
  const again = f.run('ticket', 'new', '--title', 'Login', 'redirect');
  assert.notEqual(again.code, 0);
  assert.match(again.out, /already exists/);
});

test('an id that could leave the tickets folder is refused, and nothing is written', () => {
  const f = project();
  for (const bad of ['../EXP-7', '.hidden', 'a/b', 'EXP 7']) {
    const r = f.run('ticket', 'new', bad, '--title', 'Bad', 'id');
    assert.notEqual(r.code, 0, bad);
  }
  assert.ok(!fs.existsSync(records(f)));
});

test('a title that holds what looks like a secret is refused, and nothing is written', () => {
  const f = project();
  const r = f.run('ticket', 'new', 'EXP-7', '--title', 'Rotate', SECRETS.find(([name]) => name === 'an AWS key')[1]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /looks like a secret/);
  assert.ok(!fs.existsSync(records(f)));
});

test('by hand a ticket moves only to a side state and back; every other status is the run script\'s', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  for (const word of ['IN_DEV', 'DONE', 'PLAN_APPROVED', 'CLOSED']) {
    const r = f.run('ticket', 'move', 'EXP-7', word);
    assert.notEqual(r.code, 0, word);
    assert.equal(status(f, 'EXP-7'), 'NEW', word);
  }
  f.start('EXP-7');
  f.must('begin', 'test-plan');
  f.must('ticket', 'move', 'EXP-7', 'BLOCKED', '--why', 'the', 'test', 'database', 'is', 'down');
  assert.equal(status(f, 'EXP-7'), 'BLOCKED');
  f.must('ticket', 'move', 'EXP-7', 'RESUME');
  assert.equal(status(f, 'EXP-7'), 'DESIGN', 'back to the status it had');
  assert.notEqual(f.run('ticket', 'move', 'EXP-7', 'RESUME').code, 0, 'nothing to resume');
});

test('a ticket is not closed while it is in progress or while its run is active', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7');
  let r = f.run('ticket', 'close', 'EXP-7');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /still active/);
  f.must('begin', 'test-plan');
  r = f.run('ticket', 'close', 'EXP-7');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /is DESIGN/);
});

test('a role cannot write the tracker or a status log, with a file tool or through the shell', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7').planned();
  f.must('begin', 'backend');
  const trackerPath = path.join(records(f), 'TRACKER.md'), logPath = path.join(records(f), 'tickets', 'EXP-7', 'status.jsonl');
  for (const file of [trackerPath, logPath, path.join(records(f), 'tickets', 'EXP-99', 'status.jsonl')]) {
    assert.equal(f.hook('herbie', 'Write', { file_path: file, content: 'x' }).decision, 'deny', file);
    assert.equal(f.hook('herbie', 'Edit', { file_path: file, old_string: 'a', new_string: 'b' }).decision, 'deny', file);
  }
  for (const command of [
    'echo x >> .agent-team/records/TRACKER.md',
    'sed -i s/IN_DEV/DONE/ .agent-team/records/tickets/EXP-7/status.jsonl',
    'rm -rf .agent-team/records',
    'cp /tmp/t.md .agent-team/records/TRACKER.md',
    'node skills/enterprise-software-engineering-team/scripts/run.mjs ticket move EXP-7 BLOCKED',
  ]) assert.equal(f.bash('herbie', command).decision, 'deny', command);
});

test('during a run the main session changes a ticket only through the run script', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7');
  const trackerPath = path.join(records(f), 'TRACKER.md'), logPath = path.join(records(f), 'tickets', 'EXP-7', 'status.jsonl');
  assert.equal(f.hook('main', 'Write', { file_path: trackerPath, content: 'x' }).decision, 'deny');
  assert.equal(f.hook('main', 'Write', { file_path: logPath, content: 'x' }).decision, 'deny');
  assert.equal(f.bash('main', 'echo x >> .agent-team/records/TRACKER.md').decision, 'deny');
  const run = 'node /pack/skills/enterprise-software-engineering-team/scripts/run.mjs';
  for (const command of [`${run} board`, `${run} ticket move EXP-7 BLOCKED --why waiting for the vendor`, `${run} ticket set EXP-7 priority P2`, `${run} ticket new EXP-8 --title Receipt size check`]) {
    assert.notEqual(f.bash('main', command).decision, 'deny', command);
  }
  assert.equal(f.bash('main', `${run} board && echo x >> .agent-team/records/TRACKER.md`).decision, 'deny', 'one plain command and nothing else');
});

test('a ticket records where its id came from: the user, the script, or a named ticketing system', () => {
  const f = project();
  const day = new Date().toISOString().slice(0, 10);
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.must('ticket', 'new', 'PROJ-142', '--source', 'jira', '--title', 'Expired', 'coupon');
  f.must('ticket', 'new', '--source', 'zoho-sprints', 'ZS-9', '--title', 'Receipt', 'size');
  f.must('ticket', 'new', '--title', 'Login', 'redirect');
  assert.match(rowOf(f, 'EXP-7'), /\| EXP-7 \| user \|/);
  assert.match(rowOf(f, 'PROJ-142'), /\| PROJ-142 \| jira \|/);
  assert.match(rowOf(f, 'ZS-9'), /\| ZS-9 \| zoho-sprints \|/);
  assert.match(rowOf(f, `${day}-login-redirect`), /\| generated \|/);
  assert.match(f.must('ticket', 'show', 'PROJ-142').out, /id from jira/);
});

test('a source is refused when it is not a plain name, when it claims to be generated, or when no id is given', () => {
  const f = project();
  for (const args of [
    ['PROJ-1', '--source', 'https://example.invalid/x', '--title', 'Bad', 'source'],
    ['PROJ-1', '--source', 'Jira Cloud', '--title', 'Bad', 'source'],
    ['PROJ-1', '--source', 'generated', '--title', 'Bad', 'source'],
    ['--source', 'jira', '--title', 'No', 'id', 'given'],
    ['PROJ-1', 'PROJ-2', '--title', 'Two', 'ids'],
  ]) assert.notEqual(f.run('ticket', 'new', ...args).code, 0, args.join(' '));
  assert.ok(!fs.existsSync(records(f)), 'nothing was written');
});

test('a connector to a ticketing system is refused to every role, and during a run the main session is asked first', () => {
  const f = project();
  f.must('ticket', 'new', 'PROJ-142', '--source', 'jira', '--title', 'Expired', 'coupon');
  f.start('PROJ-142').planned();
  f.must('begin', 'backend');
  for (const role of ['griot', 'vision', 'friday', 'herbie', 'jocasta', 'karen', 'edith', 'dum-e']) {
    for (const tool of ['mcp__jira__get_issue', 'mcp__clickup__get_task', 'mcp__zoho_sprints__update_item', 'WebFetch']) {
      assert.equal(f.hook(role, tool, { issue: 'PROJ-142', url: 'https://example.invalid/PROJ-142' }).decision, 'deny', `${role} ${tool}`);
    }
  }
  for (const tool of ['mcp__jira__get_issue', 'mcp__jira__add_comment']) assert.equal(f.hook('main', tool, { issue: 'PROJ-142' }).decision, 'ask', tool);
});

test('every role may read the board and a ticket\'s status log; none may write them', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7').planned();
  f.must('begin', 'backend');
  const board = path.join(records(f), 'TRACKER.md'), history = path.join(records(f), 'tickets', 'EXP-7', 'status.jsonl');
  for (const role of ['griot', 'vision', 'friday', 'herbie', 'jocasta', 'karen', 'edith', 'dum-e']) {
    for (const file of [board, history]) {
      assert.notEqual(f.hook(role, 'Read', { file_path: file }).decision, 'deny', `${role} reads ${path.basename(file)}`);
      assert.equal(f.hook(role, 'Write', { file_path: file, content: 'x' }).decision, 'deny', `${role} writes ${path.basename(file)}`);
    }
  }
});

// ---- Step 2: features, the ticket's folder with the record the run script writes, and the ticket named in the commit.

const inFolder = (f, name, id = 'EXP-7') => path.join(f.dir, 'docs', 'changes', id, name);
const record = (f, id = 'EXP-7') => fs.readFileSync(inFolder(f, 'record.md', id), 'utf8');
const INDEX = 'docs/changes/INDEX.md';
/** A light run with a ticket, taken to the point where the commit can be made. */
function readyToCommit(f, ...newArgs) {
  f.must('ticket', 'new', 'EXP-7', ...newArgs, '--title', 'Approval', 'limit');
  f.start('EXP-7').planned().stage('backend').stage('security-review').stage('qa');
  return f;
}

test('a feature name is taken only when it is in use; a new one is asked for by name', () => {
  const f = project();
  let r = f.run('ticket', 'new', 'EXP-7', '--feature', 'approvals', '--title', 'Approval', 'limit');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /There is no feature "approvals"\. Features in use: none yet/);
  assert.ok(!fs.existsSync(records(f)), 'nothing was written');

  f.must('ticket', 'new', 'EXP-7', '--new-feature', 'approvals', '--title', 'Approval', 'limit');
  assert.match(rowOf(f, 'EXP-7'), /\| Approval limit \| approvals \|/);
  f.must('ticket', 'new', 'EXP-8', '--feature', 'approvals', '--new-feature', 'receipts', '--title', 'Receipt', 'on', 'approval');
  assert.match(rowOf(f, 'EXP-8'), /\| approvals, receipts \|/);

  r = f.run('ticket', 'new', 'EXP-9', '--feature', 'approval', '--title', 'A', 'near', 'miss');
  assert.notEqual(r.code, 0, 'a near miss is not taken for the feature');
  assert.match(r.out, /Features in use: approvals, receipts/);
  r = f.run('ticket', 'new', 'EXP-9', '--new-feature', 'approvals', '--title', 'Already', 'there');
  assert.match(r.out, /already in use/);
  r = f.run('ticket', 'new', 'EXP-9', '--new-feature', 'Check Out', '--title', 'Bad', 'name');
  assert.notEqual(r.code, 0);

  f.must('ticket', 'set', 'EXP-7', 'feature', 'receipts');
  assert.match(rowOf(f, 'EXP-7'), /\| approvals, receipts \|/);
  assert.notEqual(f.run('ticket', 'set', 'EXP-7', 'feature', 'payments').code, 0);
  const b = f.must('board', '--feature', 'receipts').out;
  assert.match(b, /EXP-7: Approval limit/);
  assert.match(b, /EXP-8: Receipt on approval/);
});

test('a feature named in a committed ticket folder is known on a machine that has no records of it', () => {
  const f = project();
  f.write('docs/changes/OLD-1/plan.md', 'ticket: OLD-1\ntitle: First approval flow\nfeatures: [approvals]\n\n# OLD-1\n');
  f.must('ticket', 'new', 'EXP-7', '--feature', 'approvals', '--title', 'Approval', 'limit');
  const b = f.must('board', '--feature', 'approvals').out;
  assert.match(b, /OLD-1: First approval flow \(docs\/changes\/OLD-1\/\)/);
  assert.match(b, /EXP-7: Approval limit/);
});

test('a run with a ticket commits only with the line "Ticket: <id>" in the message', () => {
  const f = readyToCommit(project());
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), 'Add the approval limit\n\nFor ticket EXP-7.\n');
  let r = f.run('commit');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /must have the line "Ticket: EXP-7"/);
  assert.ok(!fs.existsSync(path.join(f.dir, 'docs', 'changes')), 'nothing was written before the refusal');
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  r = f.run('commit');
  assert.equal(r.code, 0, r.out);
  assert.match(f.sh('git log -1 --format=%B'), /^Ticket: EXP-7$/m);
});

test('at the commit the run script writes the ticket record from the receipts, and the file goes into the same commit', () => {
  const f = readyToCommit(project(), '--new-feature', 'approvals');
  fs.writeFileSync(path.join(f.runDir, 'plan.md'), '# Plan\n\nAdd a limit to approvals. Stages: test-plan, backend, security-review, qa.\n');
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  f.must('commit');
  const text = record(f);
  assert.match(text, /^ticket: EXP-7\ntitle: Approval limit\nfeatures: \[approvals\]\n/);
  assert.match(text, /The plan: none\. No design stage ran/);
  assert.match(text, /> Add a limit to approvals\./, 'on the light path the approved plan is kept with the ticket');
  assert.match(text, /## Stage test-plan \(karen\)[\s\S]*\| `docs\/test\/EXP-7\.md` \| created \|/);
  assert.match(text, /## Stage backend \(herbie\)[\s\S]*\| `backend\/src\/approvals\/limit\.js` \| created \|/);
  const committed = f.sh('git show --name-only --format= HEAD').split('\n');
  assert.deepEqual(committed.sort(), ['backend/src/approvals/limit.js', 'docs/changes/EXP-7/record.md', 'docs/test/EXP-7.md']);
  assert.equal(f.run('accept').code, 0, 'the file the script wrote does not count as changed outside a stage');
});

test('a change to the ticket record after the commit is found when the run is accepted', () => {
  const f = readyToCommit(project());
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  f.must('commit');
  fs.appendFileSync(inFolder(f, 'record.md'), '| `invented.js` | created | yes |\n');
  const r = f.run('accept');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /changed outside any stage: docs\/changes\/EXP-7\/record\.md/);
});

test('the record says what each role reported in its handoff, and links the plan and the results beside it', () => {
  const f = withList().planned();
  f.stage('backend').stage('security-review').stage('qa');
  f.write('docs/changes/EXP-7/results.md', '# EXP-7 results\n');
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  f.must('commit');
  const text = record(f);
  assert.match(text, /The plan: \[plan\.md\]\(plan\.md\), as the user approved it\./);
  assert.match(text, /The test results: \[results\.md\]\(results\.md\)\./);
  assert.doesNotMatch(text, /## The plan the user approved/, 'the plan is beside it, so it is not copied');
  assert.match(text, /## Stage backend \(herbie\)\n\nEnded [^\n]+\n\n- Summary: /);
  assert.equal(fs.readFileSync(inFolder(f, 'plan.md'), 'utf8'), PLAN, 'the run script does not touch the approved plan');
});

test('a handoff that holds what looks like a secret never reaches the record: the stage that wrote it does not end', () => {
  const f = withList().planned();
  const value = SECRETS.find(([name]) => name === 'an AWS key')[1];
  f.must('begin', 'backend');
  f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n');
  f.inbox('backend', { deviations: [`Used ${value} for the upload.`] });
  const r = f.run('end', 'backend');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /handoff backend: looks like it contains a secret/);
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  assert.notEqual(f.run('commit').code, 0);
  assert.ok(!fs.existsSync(inFolder(f, 'record.md')));
});

test('the index of ticket folders is generated, is not committed, and is built again on request', () => {
  const f = project();
  f.write('docs/changes/OLD-1/plan.md', 'ticket: OLD-1\ntitle: First approval flow\nfeatures: [approvals]\n\n# OLD-1\n');
  f.sh('git add -A && git -c commit.gpgsign=false commit -qm "an earlier ticket"');
  readyToCommit(f, '--feature', 'approvals');
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  f.must('commit');
  const text = fs.readFileSync(f.file(INDEX), 'utf8');
  assert.match(text, /\| EXP-7 \| Approval limit \| approvals \| READY_FOR_USER \| – \| – \| \[record\]\(EXP-7\/record\.md\) \|/);
  assert.match(text, /\| OLD-1 \| First approval flow \| approvals \| not on this machine \| \[plan\]\(OLD-1\/plan\.md\) \| – \| – \|/);
  assert.ok(!f.sh('git show --name-only --format= HEAD').split('\n').includes(INDEX), 'not in the commit');
  assert.doesNotMatch(f.sh('git status --porcelain'), /INDEX\.md/, 'and not shown as a file to add');
  assert.equal(f.run('accept').code, 0, 'the generated index does not count as changed outside a stage');
  fs.rmSync(f.file(INDEX));
  assert.match(f.must('board', '--rebuild').out, /The index of ticket folders was built again/);
  assert.equal(fs.readFileSync(f.file(INDEX), 'utf8').replace('READY_FOR_USER', 'DONE'), text.replace('READY_FOR_USER', 'DONE'));
});

test('in the ticket folder each file has one writer: the plan is VISION\'s, the results are KAREN\'s, the record and the index are no role\'s', () => {
  const f = project();
  f.start().planned().stage('backend').stage('security-review');
  f.must('begin', 'qa');
  const w = (role, rel) => f.hook(role, 'Write', { file_path: f.file(rel), content: 'x' }).decision;
  assert.notEqual(w('karen', 'docs/changes/EXP-7/results.md'), 'deny');
  assert.notEqual(w('vision', 'docs/changes/EXP-7/plan.md'), 'deny');
  for (const role of ['karen', 'vision', 'herbie', 'griot']) {
    assert.equal(w(role, 'docs/changes/EXP-7/record.md'), 'deny', `${role}: record.md`);
    assert.equal(w(role, INDEX), 'deny', `${role}: the index`);
    assert.equal(w(role, 'docs/INDEX.md'), 'deny', `${role}: docs/INDEX.md`);
  }
  assert.equal(w('karen', 'docs/changes/EXP-7/plan.md'), 'deny');
  assert.equal(w('vision', 'docs/changes/EXP-7/results.md'), 'deny');
  assert.equal(w('karen', 'docs/changes/EXP-7-approval-limit.md'), 'deny', 'no loose file beside the folders');
  assert.equal(f.bash('karen', `echo row >> ${INDEX}`).decision, 'deny');
  assert.equal(f.bash('karen', 'echo row >> docs/changes/EXP-7/record.md').decision, 'deny');
});

test('a plan that holds what looks like a secret stops the commit before the record is written', () => {
  const f = readyToCommit(project());
  fs.writeFileSync(path.join(f.runDir, 'plan.md'), `# Plan\n\nUse ${SECRETS.find(([name]) => name === 'an AWS key')[1]} for the upload.\n`);
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  const r = f.run('commit');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /plan\.md holds what looks like a secret/);
  assert.ok(!fs.existsSync(inFolder(f, 'record.md')));
});

test('a run with no ticket commits as before: no ticket line is asked for and no record is written', () => {
  const f = project();
  f.start().planned().stage('backend').stage('security-review').stage('qa');
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), 'Add the approval limit\n');
  assert.equal(f.run('commit').code, 0);
  assert.ok(!fs.existsSync(path.join(f.dir, 'docs', 'changes')));
});

// ---- Step 3: the plan's file list is approved with the gate, and a role then writes only what is on it.

const PLAN = `ticket: EXP-7
title: Approval limit
features: []

# EXP-7: Approval limit

## Files to change

- new: \`backend/src/approvals/limit.js\` (herbie)
- modify: \`backend/src/approvals/approval.service.js\` (herbie)
- new: \`backend/tests/**\` (herbie)
- read-only: \`backend/src/receipts/receipt.controller.js\`

## Activities

1. Add the limit and check it in approve().
`;
/** A project whose ticket has a plan with a file list. After `planned()` the list is in force. */
function withList(plan = PLAN) {
  const f = project();
  f.write('docs/changes/EXP-7/plan.md', plan);
  f.sh('git add -A && git -c commit.gpgsign=false commit -qm "design for EXP-7"');
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  return f.start('EXP-7');
}

test('the file list of the plan comes into force when the gate is approved, and the run script prints it', () => {
  const f = withList();
  assert.match(f.must('files').out, /No file list is in force/);
  f.planned();
  const out = f.must('files').out;
  assert.match(out, /docs\/changes\/EXP-7\/plan\.md, approved by Sam/);
  assert.match(out, /new: backend\/src\/approvals\/limit\.js/);
  assert.match(out, /read-only: backend\/src\/receipts\/receipt\.controller\.js/);
  assert.match(out, /Planned and not changed by a finished stage yet: backend\/src\/approvals\/limit\.js, backend\/src\/approvals\/approval\.service\.js/);
});

test('with the list in force a role writes a listed file and is refused any other file in its own folders', () => {
  const f = withList().planned();
  f.must('begin', 'backend');
  const w = (rel) => f.hook('herbie', 'Write', { file_path: f.file(rel), content: 'x' });
  assert.notEqual(w('backend/src/approvals/limit.js').decision, 'deny', 'listed as new');
  assert.notEqual(f.hook('herbie', 'Edit', { file_path: f.file('backend/src/approvals/approval.service.js'), old_string: 'a', new_string: 'b' }).decision, 'deny', 'listed as modify');
  assert.notEqual(w('backend/tests/limit.test.js').decision, 'deny', 'covered by a pattern');
  let r = w('backend/src/approvals/extra.js');
  assert.equal(r.decision, 'deny', 'in the role\'s folder, not on the list');
  assert.match(r.reason, /is not in the plan docs\/changes\/EXP-7\/plan\.md/);
  r = w('backend/src/receipts/receipt.controller.js');
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /marked read-only/);
  assert.equal(w('frontend/src/app.js').decision, 'deny', 'outside the role\'s folders, as before');
  for (const command of ['touch backend/src/approvals/extra.js', 'cp backend/src/approvals/limit.js backend/src/approvals/extra.js', 'echo x > backend/src/approvals/extra.js', 'rm backend/src/receipts/receipt.controller.js']) assert.equal(f.bash('herbie', command).decision, 'deny', command);
  assert.notEqual(f.bash('herbie', 'touch backend/src/approvals/limit.js').decision, 'deny');
});

test('a document under docs/ needs no entry in the list', () => {
  const f = withList().planned().stage('backend');
  f.must('begin', 'security-review');
  assert.notEqual(f.hook('edith', 'Write', { file_path: f.file('docs/security/EXP-7.md'), content: 'x' }).decision, 'deny');
});

test('before the gate is approved, and in a run whose ticket has no plan file, each role keeps its folders', () => {
  const before = withList();
  before.must('begin', 'test-plan');
  assert.notEqual(before.hook('karen', 'Write', { file_path: before.file('tests/e2e/limit.spec.js'), content: 'x' }).decision, 'deny');

  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  f.start('EXP-7').planned();
  f.must('begin', 'backend');
  assert.notEqual(f.hook('herbie', 'Write', { file_path: f.file('backend/src/approvals/extra.js'), content: 'x' }).decision, 'deny');
  assert.match(f.must('files').out, /No file list is in force/);
});

test('a file changed outside the list by a route the hook does not read fails the stage when it ends', () => {
  const f = withList().planned();
  f.must('begin', 'backend');
  f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n');
  f.write('backend/src/approvals/extra.js', 'module.exports = {};\n'); // as a script run by the role would write it
  f.inbox('backend', { changed: ['backend/src/approvals/extra.js', 'backend/src/approvals/limit.js'] });
  const r = f.run('end', 'backend');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /changed a file that is not in the plan docs\/changes\/EXP-7\/plan\.md, the file list the user approved: backend\/src\/approvals\/extra\.js/);
});

test('only the user adds a file to the list: the hook refuses `files allow` to the main session and to a role', () => {
  const f = withList().planned();
  f.must('begin', 'backend');
  const run = 'node /pack/skills/enterprise-software-engineering-team/scripts/run.mjs';
  assert.equal(f.bash('main', `${run} files allow backend/src/approvals/extra.js`).decision, 'deny');
  assert.equal(f.bash('herbie', `${run} files allow backend/src/approvals/extra.js`).decision, 'deny');
  assert.notEqual(f.bash('main', `${run} files`).decision, 'deny', 'reading the list is allowed');

  f.must('files', 'allow', 'backend/src/approvals/extra.js'); // the user, in a terminal
  assert.notEqual(f.hook('herbie', 'Write', { file_path: f.file('backend/src/approvals/extra.js'), content: 'x' }).decision, 'deny');
  assert.equal(f.hook('herbie', 'Write', { file_path: f.file('backend/src/approvals/other.js'), content: 'x' }).decision, 'deny', 'only the file named');
  for (const bad of ['../outside.js', '/etc/passwd', 'backend/**', '.agent-team/records/TRACKER.md']) assert.notEqual(f.run('files', 'allow', bad).code, 0, bad);
});

test('the record says for each file whether it was in the plan', () => {
  const f = withList().planned();
  f.must('files', 'allow', 'backend/src/approvals/extra.js');
  f.must('begin', 'backend');
  f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n');
  f.write('backend/src/approvals/extra.js', 'module.exports = {};\n');
  f.inbox('backend', { changed: ['backend/src/approvals/extra.js', 'backend/src/approvals/limit.js'] });
  f.must('end', 'backend');
  f.stage('security-review').stage('qa');
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  f.must('commit');
  const text = record(f);
  assert.equal(fs.readFileSync(inFolder(f, 'plan.md'), 'utf8'), PLAN, 'the plan is as approved');
  assert.match(text, /`backend\/src\/approvals\/limit\.js` \| created \| yes \|/);
  assert.match(text, /`backend\/src\/approvals\/extra\.js` \| created \| allowed by the user \|/);
  assert.match(text, /`docs\/test\/EXP-7\.md` \| created \| a document \|/);
  assert.equal(f.run('accept').code, 0);
});

test('a change to the plan after the approval stops the next stage', () => {
  const f = withList().planned();
  fs.appendFileSync(f.file('docs/changes/EXP-7/plan.md'), '- new: `backend/src/approvals/extra.js` (herbie)\n');
  const r = f.run('begin', 'backend');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /docs\/changes\/EXP-7\/plan\.md was changed after Sam approved it/);
});

test('a plan that lists a path no role may ever write is not approved, and nothing is recorded', () => {
  for (const bad of ['../outside.js', '.git/hooks/pre-commit', '.claude/settings.json', '.agent-team/records/TRACKER.md', '/etc/passwd']) {
    const f = withList(PLAN.replace('- read-only:', `- new: \`${bad}\`\n- read-only:`));
    f.must('begin', 'test-plan');
    f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
    f.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
    f.inbox('test-plan');
    f.must('end', 'test-plan');
    const r = f.run('approve', 'plan', '--by', 'Sam');
    assert.notEqual(r.code, 0, bad);
    assert.match(r.out, /Nothing was recorded/);
    assert.notEqual(f.run('gate', 'plan').code, 0, `${bad}: the gate is not approved`);
  }
});

test('when a file list is approved, another open ticket that lists the same file is named', () => {
  const f = withList().planned();
  f.must('abort'); // EXP-7 stays open, stopped, with its approved list on record
  f.write('docs/changes/EXP-8/plan.md', PLAN.replaceAll('EXP-7', 'EXP-8').replace('- new: `backend/tests/**` (herbie)\n', ''));
  f.sh('git add -A && git -c commit.gpgsign=false commit -qm "design for EXP-8"');
  f.must('ticket', 'new', 'EXP-8', '--title', 'Second', 'limit');
  f.start('EXP-8');
  f.must('begin', 'test-plan');
  f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
  f.write('docs/test/EXP-8.md', '# EXP-8 test plan\n');
  f.inbox('test-plan', { changed: ['docs/test/EXP-8.md'], files: ['docs/test/EXP-8.md'] });
  f.must('end', 'test-plan');
  const r = f.must('approve', 'plan', '--by', 'Sam');
  assert.match(r.out, /Warning: another open ticket on this machine lists the same file/);
  assert.match(r.out, /EXP-7 \(ABORTED\): backend\/src\/approvals\/limit\.js, backend\/src\/approvals\/approval\.service\.js/);
  assert.equal(f.run('gate', 'plan').code, 0, 'a warning, not a refusal');
});

test('a ticket that is closed, or that lists other files, gives no warning', () => {
  const f = withList().planned();
  f.must('abort');
  f.must('ticket', 'close', 'EXP-7');
  f.write('docs/changes/EXP-8/plan.md', PLAN.replaceAll('EXP-7', 'EXP-8'));
  f.sh('git add -A && git -c commit.gpgsign=false commit -qm "design for EXP-8"');
  f.must('ticket', 'new', 'EXP-8', '--title', 'Second', 'limit');
  f.start('EXP-8');
  f.must('begin', 'test-plan');
  f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
  f.write('docs/test/EXP-8.md', '# EXP-8 test plan\n');
  f.inbox('test-plan', { changed: ['docs/test/EXP-8.md'], files: ['docs/test/EXP-8.md'] });
  f.must('end', 'test-plan');
  assert.doesNotMatch(f.must('approve', 'plan', '--by', 'Sam').out, /Warning/);
});

test('the check that the plan is as approved applies to the stages after the gate, not to the planning stages done again', () => {
  const f = withList().planned();
  fs.appendFileSync(f.file('docs/changes/EXP-7/plan.md'), '- new: `backend/src/approvals/extra.js` (herbie)\n');
  assert.notEqual(f.run('begin', 'backend').code, 0, 'a stage after the gate is stopped');
  const r = f.run('begin', 'test-plan');
  assert.equal(r.code, 0, r.out);
});
