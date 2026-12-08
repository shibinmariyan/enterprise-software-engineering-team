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
const MESSAGE = 'Add the approval limit\n\nEXP-7: a claim over the limit needs a second approver.\n';

test('a ticket is made with the id given, starts as NEW, and appears in the tracker', () => {
  const f = project();
  const r = f.run('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  assert.equal(r.code, 0, r.out);
  assert.equal(status(f, 'EXP-7'), 'NEW');
  assert.match(rowOf(f, 'EXP-7'), /\| EXP-7 \| user \| – \| Approval limit \| – \| NEW \|/);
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
  assert.match(rowOf(f, 'EXP-7'), /\| EXP-7 \| user \| – \| Approval limit \| M \|/);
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
