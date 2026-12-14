import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { project, STATE_NAMESPACE, RUN } from './harness.mjs';
import { baseline } from '../../hooks/protect.mjs';
import * as codex from '../../adapters/codex.mjs';
import * as copilot from '../../adapters/copilot.mjs';
import { createPlugin } from '../../adapters/opencode.mjs';
import { evaluate, handle } from '../../hooks/bridge.mjs';
import { events as ticketEvents, stateOf as ticketState } from '../../skills/smsai/scripts/tickets.mjs';

const ready = () => project().start().planned().stage('backend').stage('security-review').stage('qa');
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const base = { hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: 't', cwd: '/p', agent_id: 'a', agent_type: 'herbie' };
const patch = '*** Begin Patch\n*** Add File: a.js\n+a\n*** Add File: b.js\n+b\n*** End Patch\n';

test('an inactive pending outbox blocks a new run and manual mutations until reconciled', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval limit'); f.start('EXP-7');
  const runDir = f.runDir, id = path.basename(runDir), preload = path.join(f.decided, 'fail-ticket.mjs');
  const log = f.file('.agent-team/records/tickets/EXP-7/status.jsonl');
  fs.writeFileSync(preload, `import fs from 'node:fs'; const rename=fs.renameSync; fs.renameSync=(a,b)=>{if(b===${JSON.stringify(log)}) throw new Error('test ticket unavailable'); return rename(a,b);};`);
  f.env.NODE_OPTIONS = `--import=${preload}`;
  assert.match(f.must('abort').out, /sync-tickets/);
  delete f.env.NODE_OPTIONS;
  assert.equal(fs.existsSync(path.join(path.dirname(runDir), 'ACTIVE')), false);
  const before = ticketEvents(f.dir, 'EXP-7');
  for (const args of [['start', '--ticket', 'EXP-7'], ['ticket', 'set', 'EXP-7', 'priority', 'high'], ['ticket', 'move', 'EXP-7', 'BLOCKED'], ['ticket', 'close', 'EXP-7']]) {
    const result = f.run(...args); assert.notEqual(result.code, 0); assert.match(result.out, /pending delivery/);
  }
  f.must('ticket', 'show', 'EXP-7');
  assert.deepEqual(ticketEvents(f.dir, 'EXP-7'), before);
  f.must('sync-tickets', id); f.must('sync-tickets', id);
  assert.equal(ticketState(f.dir, 'EXP-7').status, 'ABORTED');
  assert.equal(ticketEvents(f.dir, 'EXP-7').length, before.length + 1);
  f.start('EXP-7');
  const newer = path.basename(f.runDir);
  f.must('sync-tickets', id);
  assert.equal(ticketState(f.dir, 'EXP-7').run, newer);
});

test('runner SIGKILL after outbox acknowledgement requires explicit integrity recovery without duplicate events', () => {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval limit'); f.start('EXP-7');
  const dir = f.runDir, id = path.basename(dir), stateFile = path.join(dir, 'run.json');
  const preload = path.join(f.decided, 'kill-ack.mjs');
  // Abort first publishes a queued terminal state; kill only after that queue is acknowledged.
  fs.writeFileSync(preload, `import fs from 'node:fs'; const rename=fs.renameSync; fs.renameSync=(a,b)=>{rename(a,b); if(b===${JSON.stringify(stateFile)}) {const s=JSON.parse(fs.readFileSync(b)); if(s.status==='aborted' && s.ticketOutbox?.length===0) process.kill(process.pid,'SIGKILL');}};`);
  const before = ticketEvents(f.dir, 'EXP-7').length;
  f.env.NODE_OPTIONS = `--import=${preload}`;
  assert.equal(f.run('abort').code, null);
  delete f.env.NODE_OPTIONS;
  // The test owns this killed child, knows it had no children, and removes its exact lock.
  const lock = f.file('.agent-team/runs/.runner-lock');
  fs.unlinkSync(path.join(lock, 'owner.json')); fs.rmdirSync(lock);
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).ticketOutbox.length, 0);
  assert.match(f.run('sync-tickets', id).out, /tampered/);
  f.must('clear-tamper', id);
  f.must('sync-tickets', id); f.must('sync-tickets', id);
  assert.equal(ticketEvents(f.dir, 'EXP-7').length, before + 1);
  assert.equal(ticketState(f.dir, 'EXP-7').status, 'ABORTED');
});

test('adapters preserve sandbox disable flags, reject alternate cwd and patch extensions', () => {
  for (const adapter of [codex, copilot]) {
    const event = { ...base, tool_name: 'Bash', tool_input: { command: 'true', dangerouslyDisableSandbox: true } };
    assert.equal(adapter.normalizeEvents(event)[0].tool_input.dangerouslyDisableSandbox, true);
    for (const extra of [{ workdir: '/etc' }, { sandbox_permissions: 'require_escalated' }]) assert.throws(() => adapter.normalizeEvents({ ...event, tool_input: { command: 'true', ...extra } }), /not governed/);
    assert.throws(() => adapter.normalizeEvents({ ...base, tool_name: 'apply_patch', tool_input: { command: patch, extra: true } }), /unsupported patch/);
  }
  assert.throws(() => codex.normalizeEvents({ ...base, agent_type: 'jarvis', tool_name: 'Bash', tool_input: { command: 'true' } }), /child cannot claim/);
  assert.equal(copilot.renderDecision({ decision: 'ask', reason: 'approval' }).permissionDecision, 'deny');
});

test('a failed completion is surfaced, retained and blocks the next call', async () => {
  const f = project().start();
  const policy = f.file('broken-policy.mjs');
  fs.writeFileSync(policy, 'process.exit(1);');
  const old = process.env.AGENT_TEAM_STATE;
  process.env.AGENT_TEAM_STATE = f.env.AGENT_TEAM_STATE;
  try {
    const d = evaluate([{ ...base, cwd: f.dir, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'true' } }], { policy });
    assert.equal(d.decision, 'deny');
    const next = await handle('codex', JSON.stringify({ ...base, cwd: f.dir, tool_name: 'Bash', tool_input: { command: 'true' } }), { config: {} });
    assert.equal(next.out.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(f.run('begin', 'test-plan').out, /tampered/);
  } finally { process.env.AGENT_TEAM_STATE = old; }
});

test('OpenCode reserves duplicate call identities before awaiting SDK metadata', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const client = { session: {
    get: async () => { await gate; return { data: { id: 's' } }; },
    messages: async () => ({ data: [{ info: { id: 'm', role: 'assistant', sessionID: 's', agent: 'jarvis' }, parts: [{ type: 'tool', callID: 'c', sessionID: 's', messageID: 'm', tool: 'bash', state: { status: 'running' } }] }] }),
  } };
  const hooks = await createPlugin({ roles: ['herbie'], completionMode: 'tool-events', evaluate: async () => ({ decision: 'pass' }) })({ client, directory: '/p' });
  const input = { tool: 'bash', sessionID: 's', callID: 'c' }, output = { args: { command: 'true' } };
  const first = hooks['tool.execute.before'](input, output);
  await assert.rejects(hooks['tool.execute.before'](input, output), /duplicate pending/);
  release(); await first;
  await hooks['tool.execute.after'](input);
});

test('acceptance requires a delivery commit; a recorded commit is accepted', () => {
  const f = ready();
  assert.match(f.run('accept').out, /delivery commit is missing/);
  f.note('commit-msg.md', 'Implement approval limit\n');
  f.must('commit'); f.must('accept');
});

for (const operation of ['start', 'accept', 'abort']) {
  test(`the host hook finalizes ${operation} when the runner cannot mirror the external active note`, () => {
    const f = operation === 'accept' ? ready() : operation === 'abort' ? project().start() : project();
    if (operation === 'accept') { f.note('commit-msg.md', 'Implement approval limit\n'); f.must('commit'); }
    f.optOut = false;
    const preload = path.join(f.env.AGENT_TEAM_STATE, `mirror-${operation}.mjs`);
    fs.mkdirSync(path.dirname(preload), { recursive: true });
    fs.writeFileSync(preload, `import fs from 'node:fs';
      const rename=fs.renameSync, remove=fs.rmSync;
      const blocked=file=>String(file).startsWith(${JSON.stringify(f.env.AGENT_TEAM_STATE)}) && String(file).endsWith('/active.json');
      fs.renameSync=(a,b)=>{if(blocked(b)) throw Object.assign(new Error('fixture sandbox'),{code:'EACCES'});return rename(a,b);};
      fs.rmSync=(file,options)=>{if(blocked(file)) throw Object.assign(new Error('fixture sandbox'),{code:'EACCES'});return remove(file,options);};\n`);
    let result;
    const hook = f.hook('main', 'Bash', { command: `node ${RUN} ${operation}` }, () => {
      f.env.NODE_OPTIONS = `--import=${preload}`;
      try { result = f.run(operation); } finally { delete f.env.NODE_OPTIONS; }
      assert.equal(result.code, 0, result.out);
      assert.match(result.out, /awaiting host-hook|pending host-hook/);
      assert.equal(fs.existsSync(f.file(`.agent-team/runs/${STATE_NAMESPACE}/lifecycle-transition.json`)), true);
    });
    assert.equal(hook.decision, 'pass', hook.reason);
    assert.equal(fs.existsSync(f.file(`.agent-team/runs/${STATE_NAMESPACE}/lifecycle-transition.json`)), false);
    if (operation === 'start') assert.match(f.must('status').out, /active/);
    else assert.match(f.run('status').out, /No run is active/);
  });
}

test('a terminal run left active cannot resume ordinary mutations', () => {
  const f = project().start(), file = path.join(f.runDir, 'run.json');
  const state = JSON.parse(fs.readFileSync(file)); state.status = 'accepted';
  fs.writeFileSync(file, JSON.stringify(state)); baseline(f.dir, STATE_NAMESPACE, path.basename(f.runDir));
  assert.match(f.must('status').out, /accepted/);
  for (const args of [['begin', 'test-plan'], ['abort'], ['models', 'opus']]) {
    const result = f.run(...args); assert.notEqual(result.code, 0); assert.match(result.out, /normal mutations are refused/);
  }
});

for (const operation of ['start', 'accept', 'abort']) {
  for (const boundary of ['state', 'active']) {
    test(`real runner ${operation} interrupted after ${boundary} blocks tools and restores the prior lifecycle`, () => {
      const f = operation === 'accept' ? ready() : operation === 'abort' ? project().start() : project();
      if (operation === 'accept') { f.note('commit-msg.md', 'Implement approval limit\n'); f.must('commit'); }
      f.optOut = false;
      const root = f.file(`.agent-team/runs/${STATE_NAMESPACE}`);
      const before = operation === 'start' ? null : fs.readFileSync(path.join(f.runDir, 'run.json'), 'utf8');
      const preload = path.join(f.env.AGENT_TEAM_STATE, `kill-${operation}-${boundary}.mjs`);
      fs.mkdirSync(path.dirname(preload), { recursive: true });
      fs.writeFileSync(preload, `import fs from 'node:fs'; const rename=fs.renameSync, remove=fs.rmSync;
        const stop=file=>{if(String(file).startsWith(${JSON.stringify(root + '/')}) && String(file).endsWith(${JSON.stringify(boundary === 'state' ? '/run.json' : '/ACTIVE')})) process.kill(process.pid,'SIGKILL');};
        fs.renameSync=(a,b)=>{rename(a,b);stop(b);};fs.rmSync=(file,options)=>{remove(file,options);stop(file);};\n`);
      f.env.NODE_OPTIONS = `--import=${preload}`;
      const result = f.run(operation); delete f.env.NODE_OPTIONS;
      assert.equal(result.code, null);
      const journal = JSON.parse(fs.readFileSync(path.join(root, 'lifecycle-transition.json')));
      const lock = f.file('.agent-team/runs/.runner-lock');
      // This fixture's child is confirmed dead and has no descendants.
      fs.unlinkSync(path.join(lock, 'owner.json')); fs.rmdirSync(lock);
      assert.match(f.run('begin', 'test-plan').out, /interrupted run lifecycle/i);
      assert.match(f.must('status').out, /INTERRUPTED/);
      assert.equal(f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') }).decision, 'deny');
      f.env.CODEX_THREAD_ID = 'fixture'; assert.match(f.run('recover-run').out, /user's alone/); f.env.CODEX_THREAD_ID = '';
      f.must('recover-run');
      assert.equal(fs.existsSync(path.join(root, 'lifecycle-transition.json')), false);
      if (operation === 'start') {
        assert.equal(fs.existsSync(path.join(root, 'ACTIVE')), false);
        assert.equal(fs.existsSync(path.join(root, journal.id, 'run.json')), false);
        f.start();
      } else {
        assert.equal(fs.readFileSync(path.join(root, journal.id, 'run.json'), 'utf8'), before);
        assert.match(f.must('status').out, /active/);
        if (operation === 'accept') f.must('accept'); else f.must('abort');
      }
    });
  }
}

test('QA receipt retains the exact reviewed hashes independently of last snapshot', () => {
  const f = ready();
  const receipt = JSON.parse(fs.readFileSync(path.join(f.runDir, 'receipts/qa.json')));
  assert.equal(receipt.attemptId, 'qa:1');
  assert.ok(receipt.reviewedFiles['backend/src/approvals/limit.js']);
  f.write('docs/test/EXP-7.md', '# Changed after QA\n');
  // A mutable global snapshot must not replace evidence owned by QA's receipt.
  const lastFile = path.join(f.runDir, 'snapshots/last.json');
  const last = JSON.parse(fs.readFileSync(lastFile));
  last['docs/test/EXP-7.md'] = `644:${hash(fs.readFileSync(f.file('docs/test/EXP-7.md')))}`;
  fs.writeFileSync(lastFile, JSON.stringify(last));
  baseline(f.dir, STATE_NAMESPACE, path.basename(f.runDir));
  f.note('commit-msg.md', 'Implement approval limit\n');
  assert.match(f.run('commit').out, /files changed after QA: docs\/test\/EXP-7.md/);
});

test('a retry cannot reuse the previous attempt receipt or denied audit evidence', () => {
  const f = ready();
  f.must('begin', 'qa');
  assert.equal(fs.existsSync(path.join(f.runDir, 'receipts/qa.json')), false);
  // Deliberately synthesize a handoff outside the hook and reconcile integrity as the fixture owner.
  const handoff = { changed: [], verdict: 'pass', results: ['pass'], defects: [], verified: ['AC1'], verifiedAgainstMock: [], notRunCriteria: [], notVerified: [], changeRecord: '' };
  fs.writeFileSync(path.join(f.runDir, 'inbox/qa.json'), JSON.stringify(handoff));
  baseline(f.dir, STATE_NAMESPACE, path.basename(f.runDir));
  f.hook('karen', 'Bash', { command: 'sudo true' });
  f.must('end', 'qa');
  f.note('commit-msg.md', 'Implement approval limit\n');
  const result = f.run('commit');
  assert.notEqual(result.code, 0); assert.match(result.out, /no successful identified tool call by karen/);
});

test('interrupted delivery commit is reconciled once, without a duplicate commit', () => {
  const f = ready(); f.note('commit-msg.md', 'Implement approval limit\n');
  const parent = f.sh('git rev-parse HEAD');
  f.must('commit');
  const head = f.sh('git rev-parse HEAD'), stateFile = path.join(f.runDir, 'run.json');
  const state = JSON.parse(fs.readFileSync(stateFile));
  state.commitIntent = { parent, files: state.commit.files, branch: state.commit.branch, message: hash('Implement approval limit'), treeEntries: f.sh(`git ls-tree -r HEAD -- ${state.commit.files.join(' ')}`).split('\n').join('\0') + '\0', changedPaths: f.sh('git diff-tree --no-commit-id --name-only -r HEAD').split('\n').join('\0') + '\0' };
  delete state.commit; fs.writeFileSync(stateFile, JSON.stringify(state));
  baseline(f.dir, STATE_NAMESPACE, path.basename(f.runDir));
  assert.match(f.must('commit').out, /Recovered delivery commit/);
  assert.equal(f.sh('git rev-parse HEAD'), head); f.must('accept');
});

for (const boundary of ['intent', 'git-commit']) test(`a real process kill after ${boundary} preserves exact-once delivery`, () => {
  const f = ready(); f.note('commit-msg.md', 'Implement approval limit\n');
  const parent = f.sh('git rev-parse HEAD'), runDir = f.runDir;
  const stateFile = path.join(runDir, 'run.json');
  const preload = path.join(f.decided, `interrupt-commit-${boundary}.mjs`);
  // Kill only this private runner, after a durable intent or a completed Git child.
  // The child wrapper waits for Git to exit before killing its parent.
  fs.writeFileSync(preload, boundary === 'intent'
    ? `import fs from 'node:fs'; const rename=fs.renameSync;
       fs.renameSync=(a,b)=>{rename(a,b); if(b===${JSON.stringify(stateFile)} && JSON.parse(fs.readFileSync(b)).commitIntent) process.kill(process.pid,'SIGKILL');};`
    : `import cp from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module';
       const spawn=cp.spawnSync; cp.spawnSync=(cmd,args,...rest)=>{const result=spawn(cmd,args,...rest);
       if(cmd==='git' && args.includes('commit') && result.status===0) process.kill(process.pid,'SIGKILL'); return result;}; syncBuiltinESMExports();`);
  f.env.NODE_OPTIONS = `--import=${preload}`;
  const interrupted = f.run('commit');
  delete f.env.NODE_OPTIONS;
  assert.equal(interrupted.code, null);
  const pending = JSON.parse(fs.readFileSync(stateFile));
  assert.ok(pending.commitIntent); assert.equal(pending.commit, undefined);
  const interruptedHead = f.sh('git rev-parse HEAD');
  assert.equal(interruptedHead === parent, boundary === 'intent');
  // Exact test-owned lock; the killed runner has no surviving child processes.
  const lock = path.join(f.dir, '.agent-team/runs/.runner-lock');
  fs.unlinkSync(path.join(lock, 'owner.json')); fs.rmdirSync(lock);
  assert.match(f.run('commit').out, /tampered/);
  f.must('clear-tamper');
  const resumed = f.must('commit');
  assert.match(resumed.out, boundary === 'intent' ? /Committed/ : /Recovered delivery commit/);
  const delivered = JSON.parse(fs.readFileSync(stateFile));
  assert.equal(delivered.commitIntent, undefined);
  assert.equal(f.sh('git rev-list --count HEAD'), '2');
  assert.equal(delivered.commit.sha, f.sh('git rev-parse HEAD'));
  if (boundary === 'git-commit') assert.equal(delivered.commit.sha, interruptedHead);
  assert.equal(f.sh('git diff --name-only HEAD'), '');
  f.must('accept');
});


test('Codex agent sessions cannot give direct runner approvals', () => {
  const f = project().start(); f.env.CODEX_THREAD_ID = 'agent-thread';
  const result = f.run('approve', 'plan', '--by', 'Impersonated');
  assert.notEqual(result.code, 0); assert.match(result.out, /user's alone/);
  assert.equal(fs.existsSync(path.join(f.decided, 'approvals/plan.json')), false);
});

test('real bridge policy denies sandbox bypass flags on Codex and Copilot', async () => {
  const f = project();
  for (const host of ['codex', 'copilot']) {
    const result = await handle(host, JSON.stringify({ ...base, cwd: f.dir, tool_name: 'Bash', tool_input: { command: 'true', dangerouslyDisableSandbox: true } }), { config: {} });
    assert.equal(host === 'codex' ? result.out.hookSpecificOutput?.permissionDecision : result.out.permissionDecision, 'deny');
  }
});

test('commit recovery refuses altered content with the same parent, message and paths', () => {
  const f = ready(); f.note('commit-msg.md', 'Implement approval limit\n');
  const parent = f.sh('git rev-parse HEAD'); f.must('commit');
  const stateFile = path.join(f.runDir, 'run.json'), state = JSON.parse(fs.readFileSync(stateFile));
  const files = state.commit.files;
  const treeEntries = f.sh(`git ls-tree -r HEAD -- ${files.join(' ')}`).split('\n').join('\0') + '\0';
  const changedPaths = f.sh('git diff-tree --no-commit-id --name-only -r HEAD').split('\n').join('\0') + '\0';
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 999999 };\n');
  f.sh('git add -- backend/src/approvals/limit.js'); f.sh('git -c commit.gpgsign=false commit --amend --no-edit -q');
  state.commitIntent = { parent, files, branch: state.commit.branch, message: hash('Implement approval limit'), treeEntries, changedPaths };
  delete state.commit; fs.writeFileSync(stateFile, JSON.stringify(state)); baseline(f.dir, STATE_NAMESPACE, path.basename(f.runDir));
  const result = f.run('commit'); assert.notEqual(result.code, 0); assert.match(result.out, /cannot be reconciled/);
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).commit, undefined);
});

test('a receipt persistence failure cannot mark a stage done', () => {
  const f = project().start().planned().stage('backend').stage('security-review');
  f.must('begin', 'qa');
  f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
  f.inbox('qa');
  // A non-regular destination deterministically fails replacement, even under a privileged test user.
  const receipt = path.join(f.runDir, 'receipts/qa.json');
  fs.mkdirSync(receipt);
  baseline(f.dir, STATE_NAMESPACE, path.basename(f.runDir));
  const result = f.run('end', 'qa');
  assert.notEqual(result.code, 0);
  assert.match(result.out, /non-regular/);
  const state = JSON.parse(fs.readFileSync(path.join(f.runDir, 'run.json')));
  assert.notEqual(state.stages.qa.status, 'done');
  fs.rmdirSync(receipt);
  baseline(f.dir, STATE_NAMESPACE, path.basename(f.runDir));
  f.must('end', 'qa');
  assert.equal(JSON.parse(fs.readFileSync(receipt)).attemptId, 'qa:1');
});

test('an interrupted real stage completion blocks delivery until inspected and rolled back', () => {
  const f = project().start().planned().stage('backend').stage('security-review');
  f.must('begin', 'qa');
  f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
  f.inbox('qa');
  const runDir = f.runDir, stateFile = path.join(runDir, 'run.json');
  const before = JSON.parse(fs.readFileSync(stateFile));
  const snapshot = fs.readFileSync(path.join(runDir, 'snapshots/last.json'), 'utf8');
  const receipt = path.join(runDir, 'receipts/qa.json');
  // Test-only preload kills a private runner after its receipt rename; no production fault switch.
  const preload = path.join(f.decided, 'interrupt-completion.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs';
    const rename = fs.renameSync;
    fs.renameSync = (a,b) => { rename(a,b); if (b === ${JSON.stringify(receipt)}) process.kill(process.pid, 'SIGKILL'); };\n`);
  f.env.NODE_OPTIONS = `--import=${preload}`;
  const interrupted = f.run('end', 'qa');
  delete f.env.NODE_OPTIONS;
  assert.equal(interrupted.code, null);
  assert.equal(fs.existsSync(path.join(runDir, 'stage-transition.json')), true);
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).stages.qa.status, 'running');
  // The test owns the killed child and knows it had no children. Remove only its exact lock.
  const lock = path.join(f.dir, '.agent-team/runs/.runner-lock');
  fs.unlinkSync(path.join(lock, 'owner.json')); fs.rmdirSync(lock);
  assert.match(f.must('status').out, /INTERRUPTED stage transition/);
  for (const command of [['end', 'qa'], ['begin', 'qa'], ['commit'], ['accept'], ['reset']]) {
    const result = f.run(...command);
    assert.notEqual(result.code, 0); assert.match(result.out, /interrupted stage transition/i);
  }
  const unacknowledged = f.run('recover-stage');
  assert.notEqual(unacknowledged.code, 0); assert.match(unacknowledged.out, /tampered/);
  f.env.CODEX_THREAD_ID = 'agent-thread';
  assert.match(f.run('recover-stage').out, /user's alone/);
  f.env.CODEX_THREAD_ID = '';
  f.must('clear-tamper'); f.must('recover-stage');
  const restored = JSON.parse(fs.readFileSync(stateFile));
  assert.deepEqual(restored.stages, before.stages);
  assert.equal(restored.tamperCleared.length, 1);
  assert.equal(fs.readFileSync(path.join(runDir, 'snapshots/last.json'), 'utf8'), snapshot);
  assert.equal(fs.existsSync(receipt), false);
  assert.equal(fs.existsSync(path.join(runDir, 'stage-transition.json')), false);
  f.must('end', 'qa');
  assert.equal(JSON.parse(fs.readFileSync(receipt)).attemptId, 'qa:1');
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).stages.qa.status, 'done');
});

test('an interrupted stage restart restores dependent receipts and attempt counters before retry', () => {
  const f = ready(), runDir = f.runDir;
  const files = ['run.json', 'receipts/backend.json', 'receipts/security-review.json', 'receipts/qa.json', 'handoffs/backend.json', 'inbox/backend.json', 'snapshots/backend.json'];
  const prior = Object.fromEntries(files.map(file => [file, fs.readFileSync(path.join(runDir, file), 'utf8')]));
  const preload = path.join(f.decided, 'interrupt-begin.mjs');
  const receipt = path.join(runDir, 'receipts/qa.json');
  fs.writeFileSync(preload, `import fs from 'node:fs'; const unlink = fs.unlinkSync;
    fs.unlinkSync = file => { unlink(file); if (file === ${JSON.stringify(receipt)}) process.kill(process.pid, 'SIGKILL'); };\n`);
  f.env.NODE_OPTIONS = `--import=${preload}`;
  const interrupted = f.run('begin', 'backend');
  delete f.env.NODE_OPTIONS;
  assert.equal(interrupted.code, null);
  assert.equal(fs.existsSync(path.join(runDir, 'stage-transition.json')), true);
  const lock = path.join(f.dir, '.agent-team/runs/.runner-lock');
  // Only this test-owned, killed runner used this lock; it had no child processes.
  fs.unlinkSync(path.join(lock, 'owner.json')); fs.rmdirSync(lock);
  assert.match(f.must('status').out, /INTERRUPTED stage transition/);
  assert.match(f.run('begin', 'backend').out, /interrupted stage transition/i);
  const reset = f.run('reset');
  assert.notEqual(reset.code, 0); assert.match(reset.out, /interrupted stage transition/i);
  assert.match(f.run('recover-stage').out, /tampered/);
  f.must('clear-tamper'); f.must('recover-stage');
  for (const file of files.filter(file => file !== 'run.json')) assert.equal(fs.readFileSync(path.join(runDir, file), 'utf8'), prior[file]);
  const restored = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json')));
  assert.deepEqual(restored.stages, JSON.parse(prior['run.json']).stages);
  assert.equal(restored.tamperCleared.length, 1);
  f.must('begin', 'backend');
  const state = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json')));
  assert.equal(state.stages.backend.spans.at(-1).id, 'backend:2');
  assert.equal(state.stages.backend.fixCycles, 1);
  for (const id of ['security-review', 'qa']) {
    assert.equal(state.stages[id].status, 'stale');
    assert.equal(fs.existsSync(path.join(runDir, `receipts/${id}.json`)), false);
  }
  assert.equal(fs.existsSync(path.join(runDir, 'handoffs/backend.json')), false);
  assert.equal(fs.existsSync(path.join(runDir, 'inbox/backend.json')), false);
});

test('a stage-begin snapshot failure preserves completed receipts, handoffs and counters', () => {
  const f = ready(), runDir = f.runDir;
  const files = ['run.json', 'receipts/backend.json', 'receipts/security-review.json', 'receipts/qa.json', 'handoffs/backend.json', 'inbox/backend.json'];
  const prior = Object.fromEntries(files.map(file => [file, fs.readFileSync(path.join(runDir, file), 'utf8')]));
  const snapshot = path.join(runDir, 'snapshots/backend.json'), original = fs.readFileSync(snapshot);
  fs.unlinkSync(snapshot); fs.mkdirSync(snapshot);
  baseline(f.dir, STATE_NAMESPACE, path.basename(runDir));
  const result = f.run('begin', 'backend');
  assert.notEqual(result.code, 0); assert.match(result.out, /non-regular/);
  for (const file of files) assert.equal(fs.readFileSync(path.join(runDir, file), 'utf8'), prior[file]);
  assert.equal(fs.existsSync(path.join(runDir, 'stage-transition.json')), false);
  fs.rmdirSync(snapshot); fs.writeFileSync(snapshot, original);
  baseline(f.dir, STATE_NAMESPACE, path.basename(runDir));
  f.must('begin', 'backend');
  assert.equal(JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'))).stages.backend.fixCycles, 1);
});

for (const boundary of ['approval', 'state']) {
  test(`an interrupted approval after ${boundary} blocks hooks and restores the approved file list before retry`, () => {
    const f = project();
    f.write('docs/changes/EXP-7/plan.md', 'ticket: EXP-7\ntitle: Approval limit\nfeatures: []\n\n## Files to change\n\n- new: `backend/src/approvals/limit.js` (herbie)\n');
    f.must('ticket', 'new', 'EXP-7', '--title', 'Approval limit');
    f.start('EXP-7');
    f.must('begin', 'test-plan');
    f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
    f.write('docs/test/EXP-7.md', '# EXP-7 test plan\n'); f.inbox('test-plan'); f.must('end', 'test-plan');
    const runDir = f.runDir, stateFile = path.join(runDir, 'run.json');
    const approval = path.join(f.decided, 'approvals/plan.json');
    const prior = JSON.parse(fs.readFileSync(stateFile));
    const preload = path.join(f.decided, 'interrupt-approval.mjs');
    const stop = boundary === 'approval' ? approval : stateFile;
    fs.writeFileSync(preload, `import fs from 'node:fs'; const rename = fs.renameSync; fs.renameSync = (a,b) => { rename(a,b); if(b === ${JSON.stringify(stop)}) process.kill(process.pid, 'SIGKILL'); };\n`);
    f.env.NODE_OPTIONS = `--import=${preload}`;
    const interrupted = f.run('approve', 'plan', '--by', 'Sam'); delete f.env.NODE_OPTIONS;
    assert.equal(interrupted.code, null); assert.equal(fs.existsSync(path.join(runDir, 'stage-transition.json')), true);
    const lock = path.join(f.dir, '.agent-team/runs/.runner-lock');
    // This private runner was killed and had no children; remove only its owned lock files.
    fs.unlinkSync(path.join(lock, 'owner.json')); fs.rmdirSync(lock);
    assert.match(f.run('begin', 'backend').out, /interrupted stage transition/i);
    assert.notEqual(f.run('recover-stage').code, 0);
    f.must('clear-tamper');
    for (const tool of ['Read', 'TaskGet']) {
      const result = f.hook('herbie', tool, { file_path: f.file('backend/package.json') });
      assert.equal(result.decision, 'deny'); assert.match(result.reason, /transition is pending/);
    }
    f.must('recover-stage');
    assert.equal(fs.existsSync(approval), false);
    const restored = JSON.parse(fs.readFileSync(stateFile));
    assert.deepEqual(restored.approvedFiles, prior.approvedFiles);
    assert.equal(restored.tamperCleared.length, 1);
    assert.notEqual(f.run('gate', 'plan').code, 0);
    f.must('approve', 'plan', '--by', 'Sam');
    const current = JSON.parse(fs.readFileSync(stateFile));
    assert.equal(current.approvedFiles.files[0].glob, 'backend/src/approvals/limit.js');
    assert.equal(JSON.parse(fs.readFileSync(approval)).approvals.length, 1);
    f.must('begin', 'backend');
    const denied = f.hook('herbie', 'Write', { file_path: f.file('backend/src/approvals/unlisted.js'), content: 'no' });
    assert.equal(denied.decision, 'deny'); assert.match(denied.reason, /not in the plan/);
  });
}
