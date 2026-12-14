import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { project, HOOK, STATE_NAMESPACE } from './harness.mjs';
import { SAFE, INTERNAL_TOOLS } from '../../hooks/tool-names.mjs';
import { mark } from '../../hooks/protect.mjs';

const deniedWithoutEffect = (f, caller, tool, input, reason) => {
  const target = f.file('backend/src/approvals/approval.service.js');
  const before = fs.readFileSync(target);
  let ran = false;
  const result = f.hook(caller, tool, input, () => { ran = true; fs.writeFileSync(target, 'unauthorized'); });
  assert.equal(result.decision, 'deny', JSON.stringify(result));
  assert.match(result.reason, reason);
  assert.equal(ran, false);
  assert.deepEqual(fs.readFileSync(target), before);
};

test('canonical pre-call integrity refusal covers shell, reads, internal tools and dispatch', () => {
  const f = project().start();
  const record = path.join(f.runDir, 'run.json');
  const state = JSON.parse(fs.readFileSync(record, 'utf8'));
  fs.writeFileSync(record, JSON.stringify({ ...state, unauthorized: true }));
  for (const [caller, tool, input] of [
    ['herbie', 'Bash', { command: 'npm test --prefix backend' }],
    ['herbie', 'Read', { file_path: f.file('backend/package.json') }],
    ['herbie', 'TodoWrite', { todos: [] }],
    ['main', 'Agent', { subagent_type: 'smsai:herbie', model: 'sonnet' }],
    ['main', 'UnknownWriteTool', {}],
  ]) deniedWithoutEffect(f, caller, tool, input, /integrity/);
  const log = fs.readFileSync(path.join(f.runDir, 'log/audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(log.filter(e => e.tool === 'tamper-check').length, 1);
  assert.ok(log.slice(-5).every(e => e.decision === 'deny'));
});

test('a retained completion-hook failure denies the next otherwise allowed call', () => {
  const f = project().start();
  assert.equal(mark(f.dir, STATE_NAMESPACE, path.basename(f.runDir), ['completion-hook failure'], 'fixture'), true);
  deniedWithoutEffect(f, 'herbie', 'Read', { file_path: f.file('backend/package.json') }, /integrity/);
});

test('missing or malformed integrity records deny even internal tools before effect', () => {
  for (const malformed of [false, true]) {
    const f = project().start();
    const record = path.join(f.decided, 'manifest.json');
    if (malformed) fs.writeFileSync(record, '{');
    else fs.unlinkSync(record);
    deniedWithoutEffect(f, 'main', 'TodoWrite', { todos: [] }, /missing or unreadable/);
  }
});

test('unknown tools deny for specialists with or without an active run and for an active main session', () => {
  const f = project();
  deniedWithoutEffect(f, 'herbie', 'UnknownWriteTool', {}, /does not govern/);
  f.start();
  deniedWithoutEffect(f, 'herbie', 'UnknownWriteTool', {}, /does not govern/);
  deniedWithoutEffect(f, 'main', 'UnknownWriteTool', {}, /does not govern/);
});

test('outside-run user calls retain host permissions; known reads and internal tools remain available', () => {
  const f = project();
  assert.equal(f.hook('main', 'UnknownWriteTool', {}).decision, 'pass');
  f.start();
  assert.equal(f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') }).decision, 'pass');
  for (const tool of INTERNAL_TOOLS) {
    assert.equal(f.hook('herbie', tool, {}).decision, 'pass', tool);
  }
  for (const tools of Object.values(SAFE)) {
    for (const tool of tools) assert.equal(INTERNAL_TOOLS.has(tool), true, tool);
  }
});

test('invalid policy layers also deny internal tools during governed work', () => {
  const f = project().start();
  f.write('agent-team.policy.json', '{');
  deniedWithoutEffect(f, 'herbie', 'TodoWrite', {}, /policy layer file has a problem/);
});


test('explicit controller acknowledgements cover allowed writes and completed integrity bookkeeping', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  const file = path.join(f.runDir, 'inbox/backend.json');
  const payload = {tool_name: 'Write', tool_input: {file_path: file, content: '{}'}, cwd: f.dir, session_id: 'native-session', agent_id: 'native-child', agent_type: 'smsai:herbie', tool_use_id: 'native-write'};
  const send = (phase, explicit = true) => {
    const r = spawnSync(process.execPath, [HOOK, ...(explicit ? ['--explicit-pass'] : [])], {env: f.env, input: JSON.stringify({...payload, hook_event_name: phase}), encoding: 'utf8'});
    assert.equal(r.status, 0, r.stderr);
    if (!r.stdout.trim()) return null;
    const output = JSON.parse(r.stdout).hookSpecificOutput;
    assert.equal(output.hookEventName, explicit ? phase : 'PreToolUse');
    return output.permissionDecision;
  };
  assert.equal(send('PreToolUse', false), null, 'existing native silent-pass contract');
  assert.equal(send('PreToolUse'), 'pass');
  fs.writeFileSync(file, '{}');
  assert.equal(send('PostToolUse'), 'pass');
  fs.appendFileSync(path.join(f.runDir, 'run.json'), ' ');
  assert.equal(send('PreToolUse'), 'deny');
  assert.equal(send('PostToolUse'), 'deny');
});

test('explicit completion refuses a non-file integrity record', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  const payload = {tool_name: 'Write', tool_input: {file_path: path.join(f.runDir, 'inbox/backend.json'), content: '{}'}, cwd: f.dir, session_id: 'native-session', agent_id: 'native-child', agent_type: 'smsai:herbie', tool_use_id: 'native-write'};
  const send = phase => spawnSync(process.execPath, [HOOK, '--explicit-pass'], {env: f.env, input: JSON.stringify({...payload, hook_event_name: phase}), encoding: 'utf8'});
  assert.equal(JSON.parse(send('PreToolUse').stdout).hookSpecificOutput.permissionDecision, 'pass');
  fs.writeFileSync(payload.tool_input.file_path, '{}');
  // A retained allowed-call token cannot excuse an unreadable record.
  const manifest = path.join(f.decided, 'manifest.json');
  fs.unlinkSync(manifest); fs.mkdirSync(manifest);
  const result = send('PostToolUse');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
});


test('explicit completion preserves missing or unreadable integrity records for reconciliation', () => {
  for (const withToken of [false, true]) for (const malformed of [false, true]) {
    const f = project().start().planned();
    f.must('begin', 'backend');
    const payload = {tool_name: 'Write', tool_input: {file_path: path.join(f.runDir, 'inbox/backend.json'), content: '{}'}, cwd: f.dir, session_id: 'native-session', agent_id: 'native-child', agent_type: 'smsai:herbie', tool_use_id: 'native-write'};
    const send = phase => {
      const r = spawnSync(process.execPath, [HOOK, '--explicit-pass'], {env: f.env, input: JSON.stringify({...payload, hook_event_name: phase}), encoding: 'utf8'});
      assert.equal(r.status, 0, r.stderr);
      const result = JSON.parse(r.stdout).hookSpecificOutput;
      assert.equal(result.hookEventName, phase);
      return result.permissionDecision;
    };
    if (withToken) assert.equal(send('PreToolUse'), 'pass');
    fs.writeFileSync(payload.tool_input.file_path, '{}');
    const manifest = path.join(f.decided, 'manifest.json');
    if (malformed) fs.writeFileSync(manifest, '{');
    else fs.unlinkSync(manifest);
    assert.equal(send('PostToolUse'), 'deny');
    if (malformed) assert.equal(fs.readFileSync(manifest, 'utf8'), '{');
    else assert.equal(fs.existsSync(manifest), false, 'must not silently rebaseline');
    assert.equal(send('PreToolUse'), 'deny');
  }
});
