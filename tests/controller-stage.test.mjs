import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {project,HOOK} from './regression/harness.mjs';
import {createEffects} from '../skills/smsai/scripts/controller-effects.mjs';
import {completeControlledStage} from '../skills/smsai/scripts/controller-stage.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(){
  const f=project().start().planned();f.must('begin','backend');
  const authority=path.join(path.dirname(f.dir),path.basename(f.dir)+'-controller');fs.mkdirSync(authority,{mode:0o700});
  const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'run.json')));
  const source='backend/src/approvals/approval.service.js';
  const approvalFile=path.join(f.decided,'approvals','plan.json');
  const assignment={run:state.id,stage:'backend',attempt:state.stages.backend.spans.at(-1).id,role:'herbie',path:source,expectedSha256:hash(fs.readFileSync(f.file(source))),inboxPath:path.relative(f.dir,path.join(f.runDir,'inbox','backend.json')),approvalSha256:hash(fs.readFileSync(approvalFile)),approvedFiles:state.approvedFiles};
  const canonical=(event,args,phase)=>{
    const payload={hook_event_name:phase,cwd:f.dir,session_id:'root',agent_id:'child',agent_type:'smsai:herbie',tool_use_id:event.tool_use_id,tool_name:'Write',tool_input:{file_path:f.file(args.path),content:args.content}};
    const result=spawnSync(process.execPath,[HOOK,'--explicit-pass'],{input:JSON.stringify(payload),env:f.env,encoding:'utf8'});
    if(result.status!==0)throw Error(result.stderr);
    return JSON.parse(result.stdout).hookSpecificOutput.permissionDecision==='pass';
  };
  const effects=createEffects({project:f.dir,authority,assignment,stateFile:path.join(f.runDir,'run.json'),approvalFile,canonical});
  effects.bind({session:'root',agent:'child'});
  for(const [index,[relative,content]] of [[source,fs.readFileSync(f.file(source),'utf8')+'// controlled\n'],[assignment.inboxPath,JSON.stringify({changed:[source],summary:'controlled',tests:'not run',dependencies:[],criteriaDone:[],deviations:[],localChoices:[],notRun:['application tests'],notVerified:[]})]].entries()){
    const args={path:relative,expectedSha256:index===0?assignment.expectedSha256:'absent',content};
    const event={session_id:'root',agent_id:'child',tool_use_id:'call-'+index,tool_input:args};
    effects.apply(args,event);effects.acknowledge({...event,tool_response:{content:[{type:'text',text:'replacement-applied'}]}});
  }
  const waitPre={hook_event_name:'PreToolUse',tool_name:'wait_agent',session_id:'root',tool_use_id:'wait',turn_id:'turn',tool_input:{targets:['child']}};
  const completion={assignment,rootThread:'root',dispatch:{hook_event_name:'PostToolUse',tool_name:'spawn_agent',session_id:'root',child:'child',tool_input:{agent_type:'herbie'}},spawnCompletion:{type:'collab_tool_call',tool:'spawn_agent',status:'completed',sender_thread_id:'root',receiver_thread_ids:['child']},waitPre,waitPost:{...structuredClone(waitPre),hook_event_name:'PostToolUse',tool_response:{timed_out:false,status:{child:{completed:'done'}}}},nativeItems:[{type:'collab_tool_call',tool:'wait',status:'completed',sender_thread_id:'root',agents_states:{child:{status:'completed'}}}],exitCode:0,signal:null,timedOut:false,transportErrors:[],effects};
  const options={project:f.dir,approvalFile,completion,environment:{...f.env,NODE_OPTIONS:'--invalid-option-that-must-never-reach-the-runner'}};
  const sealFile=path.join(effects.guard.directory,'stage-completion.seal.json');
  const intentFile=path.join(effects.guard.directory,'stage-completion.intent.json');
  return {f,runDir:f.runDir,options,sealFile,intentFile,source,assignment,effects};
}

test('trusted completion seals the actual fixed runner receipt and refuses duplicate execution',async()=>{
  const x=fixture();const seal=await completeControlledStage(x.options);
  const receipt=fs.readFileSync(path.join(x.runDir,'receipts','backend.json'));
  assert.equal(seal.receiptSha256,hash(receipt));assert.equal(seal.project,x.f.dir);
  assert.deepEqual(seal.identity,{session:'root',agent:'child'});
  assert.deepEqual(JSON.parse(fs.readFileSync(x.sealFile)),seal);
  assert.ok(fs.existsSync(x.intentFile));
  await assert.rejects(completeControlledStage(x.options),/stale completion attempt/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(x.runDir,'run.json'))).stages.backend.spans.length,1);
});

test('missing native completion and stale ACTIVE cannot invoke runner end or reserve success',async()=>{
  for(const mode of ['native','active']){
    const x=fixture();
    if(mode==='native')x.options.completion.waitPost.tool_response.timed_out=true;
    else fs.writeFileSync(path.join(path.dirname(x.runDir),'ACTIVE'),'different-run');
    await assert.rejects(completeControlledStage(x.options),/native stage completion|stale completion attempt/);
    assert.equal(fs.existsSync(x.intentFile),false);assert.equal(fs.existsSync(x.sealFile),false);
    assert.equal(fs.existsSync(path.join(x.runDir,'receipts','backend.json')),false);
  }
});

test('interruption after reservation refuses retry while stage remains running',async()=>{
  const x=fixture();
  await assert.rejects(completeControlledStage({...x.options,checkpoint:phase=>{if(phase==='reserved')throw Error('interrupted');}}),/interrupted/);
  assert.ok(fs.existsSync(x.intentFile));assert.equal(fs.existsSync(x.sealFile),false);
  await assert.rejects(completeControlledStage(x.options),/EEXIST/);
  assert.equal(fs.existsSync(path.join(x.runDir,'receipts','backend.json')),false);
});

test('runner timeout and bounded output fail closed and retain reservation',async()=>{
  for(const limits of [{timeoutMs:1},{maxOutputBytes:1}]){
    const x=fixture();await assert.rejects(completeControlledStage({...x.options,...limits}),/timed out|output limit/);
    assert.ok(fs.existsSync(x.intentFile));assert.equal(fs.existsSync(x.sealFile),false);
  }
});

test('post-end receipt, approval, handoff and source corruption cannot publish a seal',async()=>{
  for(const kind of ['receipt','approval','handoff','source','native-host','active']){
    const x=fixture();
    await assert.rejects(completeControlledStage({...x.options,checkpoint:phase=>{
      if(phase!=='runner-ended')return;
      if(kind==='source')fs.appendFileSync(x.f.file(x.source),'unauthorized');
      if(kind==='handoff')fs.appendFileSync(path.join(x.runDir,'handoffs','backend.json'),' ');
      if(kind==='approval')fs.appendFileSync(x.options.approvalFile,' ');
      if(kind==='active')fs.writeFileSync(path.join(path.dirname(x.runDir),'ACTIVE'),'other');
      if(kind==='receipt'){const file=path.join(x.runDir,'receipts','backend.json');const receipt=JSON.parse(fs.readFileSync(file));receipt.attemptId='backend:other';fs.writeFileSync(file,JSON.stringify(receipt));}
      if(kind==='native-host'){const file=path.join(x.runDir,'run.json');const state=JSON.parse(fs.readFileSync(file));state.nativeHost='other';fs.writeFileSync(file,JSON.stringify(state));}
    }}),/mismatch|changed|stale/);
    assert.ok(fs.existsSync(x.intentFile));assert.equal(fs.existsSync(x.sealFile),false);
    assert.ok(fs.existsSync(path.join(x.runDir,'receipts','backend.json')));
  }
});

test('crash after runner end leaves actual receipt but never authorizes retry or seal',async()=>{
  const x=fixture();await assert.rejects(completeControlledStage({...x.options,checkpoint:phase=>{if(phase==='runner-ended')throw Error('crash');}}),/crash/);
  assert.ok(fs.existsSync(path.join(x.runDir,'receipts','backend.json')));
  assert.equal(fs.existsSync(x.sealFile),false);assert.ok(fs.existsSync(x.intentFile));
  await assert.rejects(completeControlledStage(x.options),/stale completion attempt/);
});

test('runner checks controller run and attempt pins under its lock before end mutation',()=>{
  for(const kind of ['active','attempt','state']){
    const x=fixture(),stateFile=path.join(x.runDir,'run.json'),before=fs.readFileSync(stateFile);
    const pin={run:x.assignment.run,stage:'backend',attempt:x.assignment.attempt,stateSha256:hash(before)};
    if(kind==='active')pin.run='different-run';
    if(kind==='attempt')pin.attempt='different-attempt';
    if(kind==='state')pin.stateSha256='0'.repeat(64);
    x.f.env.SMSAI_CONTROLLER_END=JSON.stringify(pin);
    const result=x.f.run('end','backend');assert.notEqual(result.code,0);assert.match(result.out,/Controlled end/);
    assert.deepEqual(fs.readFileSync(stateFile),before);
    assert.equal(fs.existsSync(path.join(x.runDir,'receipts','backend.json')),false);
  }
});

test('failed runner span and reviewed snapshot mismatch cannot seal',async()=>{
  for(const kind of ['failed','reviewed']){
    const x=fixture();await assert.rejects(completeControlledStage({...x.options,checkpoint:phase=>{
      if(phase!=='runner-ended')return;
      if(kind==='failed'){const file=path.join(x.runDir,'run.json'),state=JSON.parse(fs.readFileSync(file));state.stages.backend.spans.at(-1).outcome='failed';fs.writeFileSync(file,JSON.stringify(state));}
      else {const file=path.join(x.runDir,'receipts','backend.json'),receipt=JSON.parse(fs.readFileSync(file));receipt.reviewedFiles[x.source]='644:'+'0'.repeat(64);fs.writeFileSync(file,JSON.stringify(receipt));}
    }}),/receipt mismatch|reviewed revision mismatch/);
    assert.ok(fs.existsSync(x.intentFile));assert.equal(fs.existsSync(x.sealFile),false);
  }
});
