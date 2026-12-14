import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { enqueueTicket, flushTicketOutbox } from '../skills/smsai/scripts/ticket-outbox.mjs';
import { record, events, stateOf } from '../skills/smsai/scripts/tickets.mjs';
const moduleURL = new URL('../skills/smsai/scripts/ticket-outbox.mjs', import.meta.url).href;
function fixture(t) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-outbox-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const dir = path.join(project, 'run'); fs.mkdirSync(dir);
  record(project, 'EXP-7', { to: 'NEW' });
  const state = { id: 'run', ticket: 'EXP-7', status: 'active' };
  enqueueTicket(state, { to: 'IN_DEV', run: 'run', by: 'run script', with: 'herbie' });
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(state));
  return { project, dir, state };
}
for (const boundary of ['event', 'tracker', 'acknowledgement']) {
  test(`SIGKILL after ${boundary} retries delivery exactly once`, t => {
    const f = fixture(t);
    const target = boundary === 'event' ? path.join(f.project, '.agent-team/records/tickets/EXP-7/status.jsonl')
      : boundary === 'tracker' ? path.join(f.project, '.agent-team/records/TRACKER.md') : path.join(f.dir, 'run.json');
    const source = `import fs from 'node:fs'; import {flushTicketOutbox} from ${JSON.stringify(moduleURL)};
      const rename=fs.renameSync; fs.renameSync=(a,b)=>{rename(a,b);if(b===${JSON.stringify(target)}) process.kill(process.pid,'SIGKILL');};
      flushTicketOutbox(${JSON.stringify(f.project)},${JSON.stringify(f.dir)});`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', timeout: 10000 });
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    flushTicketOutbox(f.project, f.dir); flushTicketOutbox(f.project, f.dir);
    assert.equal(events(f.project, 'EXP-7').length, 2);
    assert.equal(stateOf(f.project, 'EXP-7').status, 'IN_DEV');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir, 'run.json'))).ticketOutbox, []);
  });
}
test('a ticket write failure retains the committed queue until repaired', t => {
  const f = fixture(t), log = path.join(f.project, '.agent-team/records/tickets/EXP-7/status.jsonl');
  const original = fs.readFileSync(log); fs.writeFileSync(log, '{broken');
  assert.throws(() => flushTicketOutbox(f.project, f.dir), /not valid JSON/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, 'run.json'))).ticketOutbox.length, 1);
  fs.writeFileSync(log, original); flushTicketOutbox(f.project, f.dir);
  assert.equal(events(f.project, 'EXP-7').length, 2);
});
test('a reused delivery identity with conflicting content is refused', t => {
  const f = fixture(t); flushTicketOutbox(f.project, f.dir);
  const item = f.state.ticketOutbox[0];
  assert.throws(() => record(f.project, 'EXP-7', { ...item.event, to: 'DONE', deliveryId: item.deliveryId }), /different content/);
  assert.equal(stateOf(f.project, 'EXP-7').status, 'IN_DEV');
});
test('terminal delivery explicitly clears the waiting assignee', t => {
  const f = fixture(t); flushTicketOutbox(f.project, f.dir);
  record(f.project, 'EXP-7', { to: 'DONE', with: '' });
  assert.equal(stateOf(f.project, 'EXP-7').with, '');
});
