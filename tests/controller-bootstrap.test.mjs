import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {project,HOOK} from './regression/harness.mjs';
import {createEffects} from '../skills/smsai/scripts/controller-effects.mjs';
import {completeControlledStage} from '../skills/smsai/scripts/controller-stage.mjs';
import {isBootstrapAssignment,checkControlledApproval,verifyBootstrapApproval} from '../skills/smsai/scripts/controller-bootstrap.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
const assignment={bootstrap:true,run:'run',stage:'test-plan',role:'karen',attempt:'test-plan:1',files:[{path:'docs/test/plan.md',expectedSha256:'absent'}],inboxPath:'.agent-team/inbox/test-plan.json'};
test('preapproval authority is limited to planning documents and cannot bypass existing approval',()=>{
  assert.equal(isBootstrapAssignment(assignment),true);
  assert.equal(isBootstrapAssignment({...assignment,bootstrap:false}),false);
  for(const patch of [{stage:'qa'},{stage:'backend',role:'herbie'},{files:[{path:'src/code.js',expectedSha256:'absent'}]},{approvalSha256:hash('approval')},{approvedFiles:{}},{testJobs:[{}]}])
    assert.throws(()=>isBootstrapAssignment({...assignment,...patch}),/invalid preapproval/);
  const absent='/tmp/smsai-nonexistent-bootstrap-approval-'+process.pid;
  checkControlledApproval({},assignment,absent);
  assert.throws(()=>checkControlledApproval({approvedFiles:{}},assignment,absent),/boundary/);
  assert.throws(()=>checkControlledApproval({},assignment,import.meta.filename),/already exists/);
});
test('approved stages reject linked, special, oversized and redirected approval files',()=>{
  const directory=fs.mkdtempSync('/tmp/smsai-bootstrap-reader-');
  try{
    const file=path.join(directory,'approval.json'),bytes='{"gate":"plan"}',approvedFiles={backend:['src/a.js']};
    const a={...assignment,bootstrap:false,approvalSha256:hash(bytes),approvedFiles};
    fs.writeFileSync(file,bytes);
    checkControlledApproval({approvedFiles},a,file);
    fs.symlinkSync(file,path.join(directory,'symlink'));assert.throws(()=>checkControlledApproval({approvedFiles},a,path.join(directory,'symlink')));
    fs.linkSync(file,path.join(directory,'hardlink'));assert.throws(()=>checkControlledApproval({approvedFiles},a,file),/unsafe approval file/);
    fs.unlinkSync(path.join(directory,'hardlink'));
    const fifo=path.join(directory,'fifo');assert.equal(spawnSync('mkfifo',[fifo]).status,0);
    assert.throws(()=>checkControlledApproval({approvedFiles},a,fifo),/unsafe approval file/);
    fs.writeFileSync(path.join(directory,'large'),Buffer.alloc(1048577));
    assert.throws(()=>checkControlledApproval({approvedFiles},a,path.join(directory,'large')),/unsafe approval file/);
    fs.symlinkSync(directory,path.join(directory,'redirect'));
    assert.throws(()=>checkControlledApproval({approvedFiles},a,path.join(directory,'redirect','approval.json')),/unsafe approval parent/);
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
// Actual fixed runner and canonical hook integration; native lifecycle envelopes
// are constructed here. This is not a claim of actual native Codex execution.
test('protected planning completion records exact revisions before real plan approval',async()=>{
  const f=project().start();f.must('begin','test-plan');
  f.hook('karen','Read',{file_path:f.file('backend/package.json')});
  const stateFile=path.join(f.runDir,'run.json'),state=JSON.parse(fs.readFileSync(stateFile));
  const authority=fs.mkdtempSync('/tmp/smsai-bootstrap-authority-');
  const approvalFile=path.join(f.decided,'approvals','plan.json');
  const source='docs/test/EXP-7.md',content='# EXP-7 test plan\n';
  fs.mkdirSync(path.dirname(f.file(source)),{recursive:true});
  const a={...assignment,run:state.id,attempt:state.stages['test-plan'].spans.at(-1).id,files:[{path:source,expectedSha256:'absent'}],inboxPath:path.relative(f.dir,path.join(f.runDir,'inbox','test-plan.json'))};
  const canonical=(event,args,phase)=>{
    const payload={hook_event_name:phase,cwd:f.dir,session_id:'root',agent_id:'child',agent_type:'smsai:karen',tool_use_id:event.tool_use_id,tool_name:'Write',tool_input:{file_path:f.file(args.path),content:args.content}};
    const result=spawnSync(process.execPath,[HOOK,'--explicit-pass'],{input:JSON.stringify(payload),env:f.env,encoding:'utf8'});
    if(result.status!==0)throw Error(result.stderr);return JSON.parse(result.stdout).hookSpecificOutput.permissionDecision==='pass';
  };
  const effects=createEffects({project:f.dir,authority,assignment:a,stateFile,approvalFile,canonical});effects.bind({session:'root',agent:'child'});
  const handoff={changed:[source],strategy:'unit',cases:['AC1'],testabilityFindings:[],files:[source],baseline:'1 test passing'};
  for(const [i,[relative,body]] of [[source,content],[a.inboxPath,JSON.stringify(handoff)]].entries()){
    const args={path:relative,expectedSha256:'absent',content:body},event={session_id:'root',agent_id:'child',tool_use_id:'call-'+i,tool_input:args};
    effects.apply(args,event);effects.acknowledge({...event,tool_response:{content:[{type:'text',text:'replacement-applied'}]}});
  }
  const waitPre={hook_event_name:'PreToolUse',tool_name:'wait_agent',session_id:'root',tool_use_id:'wait',turn_id:'turn',tool_input:{targets:['child']}};
  const completion={assignment:a,rootThread:'root',dispatch:{hook_event_name:'PostToolUse',tool_name:'spawn_agent',session_id:'root',child:'child',tool_input:{agent_type:'karen'}},spawnCompletion:{type:'collab_tool_call',tool:'spawn_agent',status:'completed',sender_thread_id:'root',receiver_thread_ids:['child']},waitPre,waitPost:{...waitPre,hook_event_name:'PostToolUse',tool_response:{timed_out:false,status:{child:{completed:'done'}}}},nativeItems:[{type:'collab_tool_call',tool:'wait',status:'completed',sender_thread_id:'root',agents_states:{child:{status:'completed'}}}],exitCode:0,signal:null,timedOut:false,transportErrors:[],effects};
  const seal=await completeControlledStage({project:f.dir,approvalFile,completion,environment:f.env});
  assert.equal(seal.bootstrap,true);assert.equal(seal.approvalSha256,null);assert.equal(fs.existsSync(approvalFile),false);
  assert.ok(seal.revisions.some(row=>row.path===source&&row.sha256===hash(content)));
  f.must('approve','plan','--by','Sam');
  const options={runDirectory:f.runDir,approval:JSON.parse(fs.readFileSync(approvalFile)),read:file=>({bytes:fs.readFileSync(file)}),changed:file=>f.file(file)};
  verifyBootstrapApproval(options);
  fs.appendFileSync(f.file(source),'unapproved edit');assert.throws(()=>verifyBootstrapApproval(options),/not covered/);
});
