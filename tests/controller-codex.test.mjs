import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codexEffectBinding, codexReadBinding, codexTestBinding, codexStageCompletion } from '../skills/smsai/scripts/controller-codex.mjs';
import { MAX_CONTENT_BYTES } from '../skills/smsai/scripts/controller-scope.mjs';

function fixture() {
  const args = { path: 'source.js', expectedSha256: 'revision', content: 'after' };
  return {
    assignment: { run: 'run', stage: 'backend', attempt: 'backend:1', role: 'herbie' },
    rootThread: 'root',
    dispatch: { session_id: 'root', child: 'child', tool_input: { agent_type: 'herbie' } },
    spawnCompletion: { sender_thread_id: 'root', receiver_thread_ids: ['child'] },
    event: { hook_event_name: 'PreToolUse', session_id: 'root', agent_id: 'child', agent_type: 'herbie', tool_use_id: 'call', tool_input: structuredClone(args) },
    request: { name: 'controlled', arguments: args, _meta: { sessionId: 'root', threadId: 'child', callId: 'call', 'x-codex-turn-metadata': { thread_id: 'child', parent_thread_id: 'root', session_id: 'root', thread_source: 'subagent', codex_version: '0.175.0' } } },
  };
}

test('matched native dispatch, hook and MCP envelopes bind the dispatched child', () => {
  const f = fixture();
  assert.deepEqual(codexEffectBinding(f), { session: 'root', agent: 'child' });
  // JSON object key order is not an identity or effect difference.
  f.event.tool_input = { content: 'after', path: 'source.js', expectedSha256: 'revision' };
  assert.deepEqual(codexEffectBinding(f), { session: 'root', agent: 'child' });
});

test('missing or malformed native envelopes refuse binding', () => {
  for (const key of ['assignment', 'rootThread', 'dispatch', 'spawnCompletion', 'event', 'request']) {
    const f = fixture(); delete f[key];
    assert.throws(() => codexEffectBinding(f), /native identity/);
  }
  for (const value of [null, {}, [], 'child']) {
    const f = fixture(); f.spawnCompletion.receiver_thread_ids = value;
    assert.throws(() => codexEffectBinding(f), /native identity/);
  }
});

test('cross-session, wrong-role, wrong-child, wrong-call and unpinned host data refuse binding', () => {
  const mutations = [
    f => { f.assignment.role = 'friday'; },
    f => { f.assignment.stage = 'frontend'; },
    f => { f.assignment.run = ''; },
    f => { f.assignment.attempt = ''; },
    f => { f.rootThread = ''; },
    f => { f.dispatch.child = ''; },
    f => { f.dispatch.session_id = 'other'; },
    f => { f.dispatch.agent_id = 'nested-parent'; },
    f => { f.dispatch.tool_input.agent_type = 'friday'; },
    f => { f.spawnCompletion.sender_thread_id = 'other'; },
    f => { f.spawnCompletion.receiver_thread_ids = ['other']; },
    f => { f.spawnCompletion.receiver_thread_ids.push('second'); },
    f => { f.event.hook_event_name = 'PostToolUse'; },
    f => { f.event.agent_type = 'friday'; },
    f => { f.event.agent_id = 'other'; },
    f => { f.event.session_id = 'other'; },
    f => { f.event.tool_use_id = 'other'; },
    f => { f.request._meta.callId = ''; },
    f => { f.request._meta.sessionId = 'other'; },
    f => { f.request._meta.threadId = 'other'; },
    ...['thread_id', 'parent_thread_id', 'session_id', 'thread_source', 'codex_version'].map(key => f => { f.request._meta['x-codex-turn-metadata'][key] = 'other'; }),
    f => { f.request.name = 'shell'; },
  ];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f);
    assert.throws(() => codexEffectBinding(f), /native identity/);
  }
});

test('every configured stage binds only its assigned role, including distinct security and QA children', () => {
  const config = JSON.parse(readFileSync(new URL('../skills/smsai/scripts/run-config.json', import.meta.url), 'utf8'));
  for (const stage of config.stages) {
    const f = fixture();
    f.assignment = { run: 'run', stage: stage.id, attempt: `${stage.id}:1`, role: stage.role };
    f.dispatch.tool_input.agent_type = f.event.agent_type = stage.role;
    assert.deepEqual(codexEffectBinding(f), { session: 'root', agent: 'child' }, stage.id);
    for (const wrongRole of Object.keys(config.roles).filter(role => role !== stage.role)) {
      const wrong = structuredClone(f);
      wrong.dispatch.tool_input.agent_type = wrong.event.agent_type = wrongRole;
      assert.throws(() => codexEffectBinding(wrong), /native identity/, `${stage.id}: ${wrongRole}`);
    }
  }
  const unknown = fixture();
  unknown.assignment.stage = 'unconfigured-stage';
  assert.throws(() => codexEffectBinding(unknown), /native identity/);
});

test('a matched identity cannot substitute effect arguments or smuggle authority fields', () => {
  for (const mutate of [
    f => { f.request.arguments.path = 'other.js'; },
    f => { f.request.arguments.content = 'different'; },
    f => { f.request.arguments.expectedSha256 = 'different'; },
    f => { f.request.arguments.role = 'herbie'; f.event.tool_input.role = 'herbie'; },
    f => { f.request.arguments = []; f.event.tool_input = []; },
    f => { f.request.arguments.content = 'x'.repeat(MAX_CONTENT_BYTES+1); f.event.tool_input.content = f.request.arguments.content; },
  ]) {
    const f = fixture(); mutate(f);
    assert.throws(() => codexEffectBinding(f), /native identity/);
  }
});

test('effect payload limit uses UTF-8 bytes and supports ordinary large files',()=>{
  const f=fixture();
  f.request.arguments.content='x'.repeat(MAX_CONTENT_BYTES);
  f.event.tool_input=structuredClone(f.request.arguments);
  assert.deepEqual(codexEffectBinding(f),{session:'root',agent:'child'});
  f.request.arguments.content='é'.repeat(MAX_CONTENT_BYTES/2+1);
  f.event.tool_input=structuredClone(f.request.arguments);
  assert.throws(()=>codexEffectBinding(f),/native identity/);
});

function completionFixture() {
  const f = fixture();
  f.assignment.path = 'source.js'; f.assignment.inboxPath = 'inbox/backend.json';
  f.assignment.expectedSha256 = 'a'.repeat(64);
  Object.assign(f.dispatch, { hook_event_name: 'PostToolUse', tool_name: 'spawn_agent' });
  Object.assign(f.spawnCompletion, { type: 'collab_tool_call', tool: 'spawn_agent', status: 'completed' });
  f.waitPre = { hook_event_name: 'PreToolUse', tool_name: 'wait_agent', session_id: 'root', tool_use_id: 'wait', turn_id: 'turn', tool_input: { targets: ['child'], timeout_ms: 10000 } };
  f.waitPost = { ...structuredClone(f.waitPre), hook_event_name: 'PostToolUse', tool_response: JSON.stringify({ timed_out: false, status: { child: { completed: 'finished' } } }) };
  f.nativeItems = [{ type: 'collab_tool_call', tool: 'wait', status: 'completed', sender_thread_id: 'root', agents_states: { child: { status: 'completed' } } }];
  f.exitCode = 0; f.signal = null; f.timedOut = false; f.transportErrors = [];
  // Unit contract stub; the native fixture exercises the real effect engine.
  f.effects = { effects: [f.assignment.path, f.assignment.inboxPath].map((path,index) => ({ call:`call-${index}`, path, agent: 'child', completion: 'acknowledged', nativeCompletion: 'acknowledged' })), ready: () => true };
  return f;
}

test('stage completion requires matched native wait, clean exit and settled source/handoff effects', () => {
  const f = completionFixture();
  assert.deepEqual(codexStageCompletion(f), { session: 'root', agent: 'child' });
  f.waitPost.tool_response = JSON.parse(f.waitPost.tool_response);
  assert.deepEqual(codexStageCompletion(f), { session: 'root', agent: 'child' });
});

test('missing completion envelopes cannot reach the effect readiness check', () => {
  for (const key of ['assignment', 'rootThread', 'dispatch', 'spawnCompletion', 'waitPre', 'waitPost', 'nativeItems', 'exitCode', 'signal', 'timedOut', 'transportErrors']) {
    const f = completionFixture(); delete f[key];
    f.effects.ready = () => assert.fail('invalid native completion reached readiness');
    assert.throws(() => codexStageCompletion(f), /native stage completion/, key);
  }
});

test('wrong child, role, wait correlation and unsuccessful native outcomes refuse stage completion', () => {
  const mutations = [
    f => { f.assignment.role = 'friday'; },
    f => { f.dispatch.child = 'other'; },
    f => { f.dispatch.session_id = 'other'; },
    f => { f.dispatch.hook_event_name = 'PreToolUse'; },
    f => { f.spawnCompletion.status = 'failed'; },
    f => { f.spawnCompletion.receiver_thread_ids.push('second'); },
    f => { f.waitPre.agent_id = 'child'; },
    f => { f.waitPost.agent_id = 'child'; },
    f => { f.waitPost.tool_name = 'other'; },
    f => { f.waitPost.tool_use_id = 'other'; },
    f => { f.waitPost.turn_id = 'other'; },
    f => { f.waitPost.session_id = 'other'; },
    f => { f.waitPost.tool_input.timeout_ms = 20000; },
    f => { f.waitPre.tool_input.targets = f.waitPost.tool_input.targets = ['other']; },
    f => { f.waitPost.tool_response = 'invalid-json'; },
    f => { f.waitPost.tool_response = { timed_out: true, status: { child: { completed: 'finished' } } }; },
    f => { f.waitPost.tool_response = { timed_out: false, status: { child: { running: true } } }; },
    f => { f.waitPost.tool_response = { timed_out: false, status: { child: { completed: 'finished' }, other: { completed: 'other' } } }; },
    f => { f.nativeItems = []; },
    f => { f.nativeItems[0].sender_thread_id = 'other'; },
    f => { f.nativeItems[0].agents_states.child.status = 'running'; },
    f => { f.nativeItems[0].agents_states.other = { status: 'completed' }; },
    f => { f.exitCode = 1; },
    f => { f.signal = 'SIGKILL'; },
    f => { f.timedOut = true; },
    f => { f.transportErrors = ['disconnected']; },
  ];
  for (const mutate of mutations) {
    const f = completionFixture(); mutate(f);
    f.effects.ready = () => assert.fail('invalid native completion reached readiness');
    assert.throws(() => codexStageCompletion(f), /native stage completion/);
  }
});

test('stage completion refuses pending, failed, wrong-child or missing effects and changed revisions', () => {
  for (const mutate of [
    f => { f.effects.effects.pop(); },
    f => { f.effects.effects.push(f.effects.effects[0]); },
    f => { f.effects.effects[0].path = 'other.js'; },
    f => { f.effects.effects[0].agent = 'other'; },
    f => { f.effects.effects[0].completion = 'failed'; },
    f => { delete f.effects.effects[0].nativeCompletion; },
    f => { f.effects.ready = () => false; },
    f => { delete f.effects.ready; },
  ]) {
    const f = completionFixture(); mutate(f);
    assert.throws(() => codexStageCompletion(f), /controller effects incomplete/);
  }
  const f = completionFixture();
  f.effects.ready = () => { throw Error('controller attempt requires recovery'); };
  assert.throws(() => codexStageCompletion(f), /requires recovery/);
});

test('multi-file completion requires every assigned file and accepts acknowledged incremental edits',()=>{
  const f=completionFixture();
  f.assignment.files=[{path:f.assignment.path,expectedSha256:f.assignment.expectedSha256},{path:'new.js',expectedSha256:'absent'}];
  delete f.assignment.path;delete f.assignment.expectedSha256;
  assert.throws(()=>codexStageCompletion(f),/effects incomplete/);
  f.effects.effects.push({...f.effects.effects[0],call:'new',path:'new.js'});
  f.effects.effects.push({...f.effects.effects[0],call:'incremental'});
  assert.deepEqual(codexStageCompletion(f),{session:'root',agent:'child'});
  f.effects.effects.push({...f.effects.effects[1],call:'second-handoff'});
  assert.throws(()=>codexStageCompletion(f),/effects incomplete/);
});

test('review stages can complete with a handoff-only write scope',()=>{
  for(const [stage,role] of [['security-review','edith'],['qa','karen']]){
    const f=completionFixture();
    Object.assign(f.assignment,{stage,role,files:[]});delete f.assignment.path;delete f.assignment.expectedSha256;
    f.dispatch.tool_input.agent_type=role;
    f.effects.effects.shift();
    assert.deepEqual(codexStageCompletion(f),{session:'root',agent:'child'});
    f.effects.effects.push({path:'source.js',call:'unauthorized',agent:'child',completion:'acknowledged',nativeCompletion:'acknowledged'});
    assert.throws(()=>codexStageCompletion(f),/effects incomplete/);
  }
});


test('native read binding requires exact read arguments and the same trusted child envelopes', () => {
  const prepare=()=>{
    const f=fixture();delete f.request.arguments.content;
    f.request.name='controlled_read';f.event.tool_input=structuredClone(f.request.arguments);
    return f;
  };
  assert.deepEqual(codexReadBinding(prepare()),{session:'root',agent:'child'});
  for(const mutate of [
    f=>{f.request.name='controlled';},
    f=>{f.request.arguments.content='write';},
    f=>{f.event.tool_input.expectedSha256='other';},
    f=>{f.request._meta.threadId='other';},
    f=>{f.event.agent_id='other';},
    f=>{f.event.agent_type='edith';},
    f=>{f.assignment.stage='qa';},
    f=>{f.spawnCompletion.receiver_thread_ids=['other'];},
    f=>{f.request._meta['x-codex-turn-metadata'].codex_version='unknown';},
  ]) {const f=prepare();mutate(f);assert.throws(()=>codexReadBinding(f),/native identity/);}
  assert.throws(()=>codexEffectBinding(prepare()),/native identity/);
  assert.throws(()=>codexReadBinding(fixture()),/native identity/);
});

test('test binding accepts only a matched native job selector without execution authority',()=>{
  const f=fixture();f.request.name='controlled_test';
  f.request.arguments={job:'qa'};f.event.tool_input={job:'qa'};
  assert.deepEqual(codexTestBinding(f),{session:'root',agent:'child'});
  for(const args of [{job:'../escape'},{job:''},{job:'qa',command:['sh']},{job:'qa',image:'evil'},[],null]){
    const bad=structuredClone(f);bad.request.arguments=args;bad.event.tool_input=args;
    assert.throws(()=>codexTestBinding(bad),/native identity/);
  }
  const wrong=structuredClone(f);wrong.request._meta.threadId='other';assert.throws(()=>codexTestBinding(wrong),/native identity/);
  const mismatch=structuredClone(f);mismatch.event.tool_input.job='other';assert.throws(()=>codexTestBinding(mismatch),/native identity/);
});
