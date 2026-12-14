// Deterministic trusted-ingestion fixtures, not actual native-host attestation.
// Actual native transport coverage lives in controller-launcher.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {project} from './regression/harness.mjs';
import {createHostChannel} from '../skills/smsai/scripts/controller-channel.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
function fixture(){
  const f=project().start().planned();f.must('begin','backend');
  const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'run.json'))),source='backend/src/approvals/approval.service.js',before=fs.readFileSync(f.file(source),'utf8');
  const authority=f.dir+'-live';fs.mkdirSync(authority,{mode:0o700});
  const approvalFile=path.join(f.decided,'approvals/plan.json');
  const assignment=JSON.parse(JSON.stringify({run:state.id,stage:'backend',attempt:state.stages.backend.spans.at(-1).id,role:'herbie',path:source,expectedSha256:hash(before),inboxPath:path.relative(f.dir,path.join(f.runDir,'inbox/backend.json')),approvalSha256:hash(fs.readFileSync(approvalFile)),approvedFiles:state.approvedFiles}));
  const options={project:f.dir,authority,assignment,approvalFile,environment:f.env},channel=createHostChannel(options);let id=0;
  const send=(kind,payload)=>channel.accept({channel:'smsai-live-v1',id:++id,kind,payload});
  const hook=event=>send('hook',{event});
  const dispatchPre={hook_event_name:'PreToolUse',cwd:'/tmp/native-project',session_id:'root',tool_use_id:'dispatch',turn_id:'turn',tool_name:'spawn_agent',tool_input:{agent_type:'herbie',message:'Bounded task',fork_context:false}};
  const dispatch={...dispatchPre,hook_event_name:'PostToolUse',tool_response:JSON.stringify({agent_id:'child'}),child:'child'};
  const spawnCompletion={type:'collab_tool_call',tool:'spawn_agent',status:'completed',sender_thread_id:'root',receiver_thread_ids:['child']};
  const start=()=>{hook(dispatchPre);const {child,...nativePost}=dispatch;hook(nativePost);};
  const effect=(relative,content,expectedSha256,call='write')=>{
    const args={path:relative,expectedSha256,content},pre={hook_event_name:'PreToolUse',cwd:'/tmp/native-project',session_id:'root',agent_id:'child',agent_type:'herbie',tool_use_id:call,turn_id:'child-turn',tool_name:'mcp__smsai__controlled',tool_input:args};
    hook(pre);send('effect',{rootThread:'root',dispatch,spawnCompletion,request:{name:'controlled',arguments:args,_meta:{sessionId:'root',threadId:'child',callId:call,'x-codex-turn-metadata':{thread_id:'child',parent_thread_id:'root',session_id:'root',thread_source:'subagent',codex_version:'0.175.0'}}}});
    return {...pre,hook_event_name:'PostToolUse',tool_response:{content:[{type:'text',text:'replacement-applied'}]}};
  };
  const waitPre={hook_event_name:'PreToolUse',cwd:'/tmp/native-project',session_id:'root',tool_use_id:'wait',turn_id:'wait-turn',tool_name:'wait_agent',tool_input:{targets:['child']}};
  const waitPost={...waitPre,hook_event_name:'PostToolUse',tool_response:{timed_out:false,status:{child:{completed:'done'}}}};
  const native={rootThread:'root',dispatch,spawnCompletion,waitPre,waitPost,nativeItems:[{type:'collab_tool_call',tool:'wait',status:'completed',sender_thread_id:'root',agents_states:{child:{status:'completed'}}}],exitCode:0,signal:null,timedOut:false,transportErrors:[]};
  return {f,source,before,assignment,options,channel,send,hook,start,effect,waitPre,waitPost,native};
}
test('live endpoint refuses frame replay and requires explicit recovery',()=>{
  const x=fixture();assert.throws(()=>x.channel.accept({channel:'smsai-live-v1',id:2,kind:'hook',payload:{}}),/replayed/);
  assert.ok(fs.existsSync(path.join(x.channel.directory,'blocked.json')));assert.throws(()=>createHostChannel(x.options),/explicit recovery/);
});
test('real host effect remains unresolved until the matching native Post arrives',()=>{
  const x=fixture();x.start();x.effect(x.source,x.before+'// host\n',x.assignment.expectedSha256);
  assert.equal(fs.readFileSync(x.f.file(x.source),'utf8'),x.before+'// host\n');
  x.hook(x.waitPre);assert.throws(()=>x.hook(x.waitPost),/invalid live wait/);
  assert.equal(fs.existsSync(path.join(x.channel.directory,'stage-completion.seal.json')),false);
  assert.equal(fs.existsSync(path.join(x.f.runDir,'receipts/backend.json')),false);
});
test('changed ACTIVE after native Pre cannot authorize a physical host effect',()=>{
  const x=fixture();x.start();fs.writeFileSync(path.join(path.dirname(x.f.runDir),'ACTIVE'),'other');
  assert.throws(()=>x.effect(x.source,'unauthorized',x.assignment.expectedSha256),/stale live host assignment/);
  assert.equal(fs.readFileSync(x.f.file(x.source),'utf8'),x.before);
});
test('interruption after actual host runner end retains receipt and refuses replay',async()=>{
  const x=fixture();x.start();x.hook(x.effect(x.source,x.before+'// host\n',x.assignment.expectedSha256));
  x.hook(x.effect(x.assignment.inboxPath,JSON.stringify({changed:[x.source],summary:'host',tests:'not run',dependencies:[],criteriaDone:[],deviations:[],localChoices:[],notRun:[],notVerified:[]}),'absent','handoff'));
  x.hook(x.waitPre);x.hook(x.waitPost);
  await assert.rejects(x.channel.finish(x.native,phase=>{if(phase==='runner-ended')throw Error('interrupted');}),/interrupted/);
  assert.ok(fs.existsSync(path.join(x.f.runDir,'receipts/backend.json')));assert.equal(fs.existsSync(path.join(x.channel.directory,'stage-completion.seal.json')),false);
  await assert.rejects(x.channel.finish(x.native),/requires recovery/);assert.throws(()=>createHostChannel(x.options),/stale live host assignment|explicit recovery/);
});
