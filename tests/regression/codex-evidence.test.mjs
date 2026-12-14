import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { project, STATE_NAMESPACE } from './harness.mjs';
import { handle } from '../../hooks/bridge.mjs';
import { codexStageProblems } from '../../skills/smsai/scripts/codex-evidence.mjs';

for (const source of ['explicit host', 'native environment']) {
  test(`Codex host pinned from ${source} refuses absent evidence after restart`, () => {
    const f = project();
    if (source === 'native environment') f.env.CODEX_THREAD_ID = 'native-root-thread';
    f.must('start', '--models', 'sonnet', ...(source === 'explicit host' ? ['--host', 'codex'] : []));
    // Later runner processes need no inherited host environment to enforce the pin.
    f.env.CODEX_THREAD_ID = '';
    f.must('allow-unsandboxed', '--by', 'Sam');
    const stateFile = path.join(f.runDir, 'run.json');
    assert.equal(JSON.parse(fs.readFileSync(stateFile)).nativeHost, 'codex');
    f.must('begin', 'onboarding');
    const pin = path.join(f.decided, 'native-host.json');
    const events = path.join(f.decided, 'codex-events.jsonl');
    const cases = [
      ['both missing', null, null],
      ['pin only', '{"version":1,"host":"codex"}', null],
      ['events only', null, '{}\n'],
      ['damaged pin', '{broken', '{}\n'],
      ['conflicting host', '{"version":1,"host":"other"}', '{}\n'],
      ['empty evidence', '{"version":1,"host":"codex"}', ''],
    ];
    for (const [name, host, log] of cases) {
      for (const [file, text] of [[pin, host], [events, log]]) {
        if (text === null) fs.rmSync(file, { force: true });
        else fs.writeFileSync(file, text);
      }
      const result = f.run('end', 'onboarding');
      assert.notEqual(result.code, 0, name);
      assert.match(result.out, /native Codex/, name);
      assert.equal(JSON.parse(fs.readFileSync(stateFile)).stages.onboarding.status, 'running', name);
      assert.equal(fs.existsSync(path.join(f.runDir, 'receipts/onboarding.json')), false, name);
    }
  });
}

test('start refuses unsupported, duplicate and incomplete host options without a run', () => {
  const f = project();
  for (const args of [['--host'], ['--host', 'other'], ['--host', 'codex', '--host', 'codex']]) {
    const result = f.run('start', ...args);
    assert.equal(result.code, 64);
    assert.match(result.out, /Usage: start/);
    assert.equal(fs.existsSync(f.file(`.agent-team/runs/${STATE_NAMESPACE}/ACTIVE`)), false);
  }
});

test('acceptance rechecks missing native evidence for a pinned completed receipt', () => {
  // Construct a completed receipt using the legacy fixture, then select the
  // stricter host contract to exercise acceptance independently of stage end.
  const f = project().start().planned();
  const file = path.join(f.runDir, 'run.json');
  const state = JSON.parse(fs.readFileSync(file));
  state.nativeHost = 'codex';
  fs.writeFileSync(file, JSON.stringify(state));
  // Fixture owner acknowledges the constructed state; acceptance must still
  // reject its missing lifecycle evidence rather than only its changed hash.
  f.must('clear-tamper');
  const result = f.run('accept');
  assert.notEqual(result.code, 0);
  assert.match(result.out, /stage test-plan: native Codex evidence is unavailable or damaged/);
});

test('Codex end binds dispatch, handoff bytes and completion across runner restarts', async () => {
  const f = project().start().planned(); f.must('begin', 'backend');
  const old = process.env.AGENT_TEAM_STATE;
  process.env.AGENT_TEAM_STATE = f.env.AGENT_TEAM_STATE;
  try {
    const send = async (event, phase = 'PreToolUse', tool_response) => {
      const r = await handle('codex', JSON.stringify({ session_id: 'root-session', cwd: f.dir, ...event, hook_event_name: phase, ...(phase === 'PostToolUse' ? { tool_response } : {}) }), { config: {} });
      assert.deepEqual(r.out, {}, JSON.stringify(r));
    };
    const dispatch = { tool_name: 'spawn_agent', tool_use_id: 'dispatch', tool_input: { agent_type: 'herbie', message: 'Implement backend', model: 'sonnet' } };
    await send(dispatch); await send(dispatch, 'PostToolUse', JSON.stringify({ agent_id: 'assigned-agent', nickname: 'Fixture' }));
    f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
    // This was sufficient under the former identified-call check, even without a native handoff or completion.
    const content = JSON.stringify({ changed: [], summary: 'No code change', tests: 'not run', dependencies: [], criteriaDone: [], deviations: [], localChoices: [], notRun: [], notVerified: [] }) + '\n';
    const inbox = path.join(f.runDir, 'inbox/backend.json');
    const write = { agent_id: 'assigned-agent', agent_type: 'herbie', tool_name: 'apply_patch', tool_use_id: 'handoff', tool_input: { command: `*** Begin Patch\n*** Add File: ${inbox}\n+${content.trim()}\n*** End Patch\n` } };
    await send(write); fs.writeFileSync(inbox, content); await send(write, 'PostToolUse', 'Success. Updated the following files.');
    assert.match(f.run('end', 'backend').out, /lacks a unique native Codex/);
    const wait = { tool_name: 'multi_agent_v1wait_agent', tool_use_id: 'wait', tool_input: { targets: ['assigned-agent'], timeout_ms: 10000 } };
    await send(wait); await send(wait, 'PostToolUse', JSON.stringify({ status: {}, timed_out: true }));
    assert.match(f.run('end', 'backend').out, /lacks a unique native Codex/);
    const completed = { ...wait, tool_use_id: 'wait-completed' };
    await send(completed); await send(completed, 'PostToolUse', JSON.stringify({ status: { 'assigned-agent': { completed: 'Done' } }, timed_out: false }));
    const file = path.join(f.decided, 'codex-events.jsonl'), original = fs.readFileSync(file, 'utf8');
    const events = original.trim().split('\n').map(JSON.parse);
    const variants = [
      ['reversed pre and post', (a) => [...a].reverse()],
      ['late dispatch authorization', (a) => [...a.filter(e => !(e.tool === 'Agent' && e.phase === 'pre')), ...a.filter(e => e.tool === 'Agent' && e.phase === 'pre')]],
      ['late handoff authorization', (a) => [...a.filter(e => !(e.tool === 'Write' && e.phase === 'pre')), ...a.filter(e => e.tool === 'Write' && e.phase === 'pre')]],
      ['late wait authorization', (a) => [...a.filter(e => !(e.tool === 'AgentWait' && e.phase === 'pre')), ...a.filter(e => e.tool === 'AgentWait' && e.phase === 'pre')]],
      ['wrong dispatched agent', (a) => a.map(e => e.dispatchedAgent ? { ...e, dispatchedAgent: 'someone-else' } : e)],
      ['wrong child session', (a) => a.map(e => e.agent ? { ...e, session: 'other-session' } : e)],
      ['old attempt', (a) => a.map(e => e.attempts?.length ? { ...e, attempts: [{ stage: 'backend', attempt: 'backend:0' }] } : e)],
      ['missing approved dispatch', (a) => a.filter(e => !(e.tool === 'Agent' && e.phase === 'pre'))],
      ['missing handoff completion', (a) => a.filter(e => !(e.tool === 'Write' && e.phase === 'post'))],
      ['different handoff bytes', (a) => a.map(e => e.tool === 'Write' ? { ...e, content: 'wrong' } : e)],
      ['reused assignment', (a) => [...a, a.find(e => e.dispatchedAgent)]],
      ['completion before handoff', (a) => [...a.filter(e => e.tool === 'AgentWait'), ...a.filter(e => e.tool !== 'AgentWait')]],
    ];
    for (const [name, change] of variants) {
      fs.writeFileSync(file, change(events).map(JSON.stringify).join('\n') + '\n');
      const result = f.run('end', 'backend');
      assert.notEqual(result.code, 0, name); assert.match(result.out, /lacks a unique native Codex/, name);
    }
    fs.writeFileSync(file, '{broken\n');
    assert.match(f.run('end', 'backend').out, /unavailable or damaged/);
    fs.writeFileSync(file, original);
    // Explicitly pinned runs still accept a complete matching native chain.
    assert.deepEqual(codexStageProblems(f.dir, STATE_NAMESPACE, path.basename(f.runDir),
      { id: 'backend', role: 'herbie' }, { id: 'backend:1' },
      crypto.createHash('sha256').update(content).digest('hex'), 'codex'), []);
    f.must('end', 'backend');
    const receipt = JSON.parse(fs.readFileSync(path.join(f.runDir, 'receipts/backend.json')));
    assert.equal(receipt.attemptId, 'backend:1');
  } finally { if (old === undefined) delete process.env.AGENT_TEAM_STATE; else process.env.AGENT_TEAM_STATE = old; }
});
