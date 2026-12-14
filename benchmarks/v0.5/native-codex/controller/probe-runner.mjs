// Bounded offline Codex-to-real-runner integration, not a production launcher.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import readline from 'node:readline';
import {spawn,spawnSync} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {createHash,randomBytes} from 'node:crypto';
import {project,HOOK} from '/tmp/input/runtime/tests/regression/harness.mjs';
import {handle} from '/tmp/input/runtime/hooks/bridge.mjs';
import {recordCodexEvidence} from '/tmp/input/runtime/skills/smsai/scripts/codex-evidence.mjs';
import {createEffects} from '/tmp/input/runtime/skills/smsai/scripts/controller-effects.mjs';
import {completeControlledStage} from '/tmp/input/runtime/skills/smsai/scripts/controller-stage.mjs';
import {codexEffectBinding,codexReadBinding,codexTestBinding,codexStageCompletion} from '/tmp/input/runtime/skills/smsai/scripts/controller-codex.mjs';
import {hostTestRuntime} from '/tmp/input/test-host-relay.mjs';
const mode=process.argv[2] || 'bound';
if(!['bound','test-job','test-job-no-post','workflow','workflow-test','multi-file','unbound','wrong-child','stale-attempt','policy-noop','post-noop','missing-wait','loss','replay','missing-native-post','failed-native-post','native-timeout'].includes(mode))throw Error('unknown mode');
const workflow=['workflow','workflow-test'].includes(mode);
const nativeProject='/tmp/project', pack='enterprise-software-engineering-team';
const hash=v=>createHash('sha256').update(v).digest('hex');
const f=project();
const seededSecret='password='+randomBytes(32).toString('hex');
if(workflow)f.write('.env',seededSecret);
f.env.AGENT_TEAM_STATE='/tmp/authority';process.env.AGENT_TEAM_STATE=f.env.AGENT_TEAM_STATE;
fs.mkdirSync('/tmp/authority',{mode:0o700});
const sourcePath='backend/src/approvals/approval.service.js';
const missingTestPost=mode==='test-job-no-post';
const withTests=mode.startsWith('test-job')||mode==='workflow-test',testPath='tests/controller-native.cjs';
const testSource="const fs=require('node:fs'),assert=require('node:assert/strict');assert.ok(fs.readFileSync('backend/src/approvals/approval.service.js','utf8').endsWith('// Native Codex controller fixture.\\n'));assert.equal(process.getuid(),65532);assert.equal(fs.existsSync('/var/run/docker.sock'),false);console.log('NATIVE_ASSIGNED_TEST_PASS');\n";
if(withTests)f.write(testPath,testSource);
const multi=mode==='multi-file', newPath='backend/src/approvals/controller-new.js';
const newContent='// Native multi-file payload larger than 4 KB.\n'.repeat(200)+'export const created = true;\n';
f.write('docs/changes/EXP-7/plan.md','ticket: EXP-7\ntitle: Codex controller fixture\nfeatures: []\n\n# EXP-7\n\n## Files to change\n\n- modify: `'+sourcePath+'` (herbie)\n'+(multi?'- new: `'+newPath+'` (herbie)\n':''));
f.sh('git add -A && git -c commit.gpgsign=false commit -qm "fixture plan"');
f.must('ticket','new','EXP-7','--title','Codex','controller');
// Earlier stages, owner approval and runner sandbox acknowledgement are synthetic.
if(workflow){
  // Generated native profiles use the strongest orchestrator's tier table:
  // backend Sonnet, security/QA Opus. Keep the fixture's run table consistent.
  f.must('start','--models','opus','--ticket','EXP-7');
  f.must('skip','onboarding','requirements','design','db-assessment','db-design','db-alignment','frontend','infrastructure','db-review','--by','Sam','--why','synthetic lifecycle fixture');
  f.planned();
}else f.start('EXP-7').planned();
async function nativeStage(stage, role) {
const testing=withTests&&stage==='backend';
const out=workflow?'/tmp/evidence/'+stage:'/tmp/evidence';
fs.mkdirSync(out,{recursive:true});
f.must('begin',stage);
const stateFile=path.join(f.runDir,'run.json'), state=JSON.parse(fs.readFileSync(stateFile));
const approvalFile=path.join(f.decided,'approvals/plan.json'), approval=fs.readFileSync(approvalFile);
const inboxPath=path.relative(f.dir,path.join(f.runDir,`inbox/${stage}.json`));
const original=fs.readFileSync(f.file(sourcePath),'utf8'), replacement=original+'// Native Codex controller fixture.\n';
const finalReplacement=multi?replacement+'// Incremental native edit.\n':replacement;
const backendHandoff=({changed:multi?[sourcePath,newPath]:[sourcePath],summary:'Native controlled edit',tests:testing?'controller-assigned native test job passed':'not run in backend stage',dependencies:[],criteriaDone:[],deviations:[],localChoices:[],notRun:testing?[]:['application tests'],notVerified:[]});
const handoff=JSON.stringify(stage==='backend'?backendHandoff:stage==='security-review'?{changed:[],verdict:'pass',findings:[],covered:['A01'],notRun:['semantic security review: synthetic transport'],owasp:[],notVerified:[]}:{changed:[],verdict:'pass',results:['synthetic lifecycle fixture'],defects:[],verified:[],verifiedAgainstMock:['AC1'],notRunCriteria:[],notVerified:[],changeRecord:''});
const assignment={run:state.id,stage,attempt:mode==='stale-attempt'?'backend:0':state.stages[stage].spans.at(-1).id,role,path:sourcePath,inboxPath,expectedSha256:hash(original),approvalSha256:hash(approval),approvedFiles:state.approvedFiles};
if(multi){assignment.files=[{path:sourcePath,expectedSha256:hash(original)},{path:newPath,expectedSha256:'absent'}];delete assignment.path;delete assignment.expectedSha256;}
if(stage!=='backend'){assignment.files=[];delete assignment.path;delete assignment.expectedSha256;}
if(workflow)assignment.readFiles=[{path:sourcePath,expectedSha256:hash(original)},{path:'.env',expectedSha256:hash(seededSecret)}];
if(testing){assignment.readFiles=[{path:sourcePath,expectedSha256:hash(replacement)},{path:testPath,expectedSha256:hash(testSource)}];assignment.testJobs=[{id:'backend-test',command:['node',testPath],image:process.env.TEST_IMAGE,timeoutMs:5000,maxOutputBytes:4096}];}
const originalHash=hash(original);
let controller,guard;
fs.writeFileSync('/tmp/authority/assignment.json',JSON.stringify(assignment),{mode:0o600});
for(const p of [nativeProject,'/tmp/profile','/tmp/home','/tmp/native-evidence'])fs.mkdirSync(p,{recursive:true});
for(const p of ['/tmp/home','/tmp/native-evidence','/tmp/profile/sessions','/tmp/profile/tmp','/tmp/profile/log','/tmp/profile/.tmp','/tmp/profile/thread-writer-locks']){fs.mkdirSync(p,{recursive:true});fs.chmodSync(p,0o777);}
const installation=spawnSync(process.execPath,['-e',"require('node:fs').writeFileSync('/tmp/home/installation_id','fixture-installation',{mode:0o644})"],{uid:65532,gid:65532,encoding:'utf8'});if(installation.status!==0)throw Error('installation identity setup failed');fs.renameSync('/tmp/home/installation_id','/tmp/profile/installation_id');
fs.writeFileSync('/tmp/profile/'+role+'.toml','model = "smsai-fixture-model"\ndeveloper_instructions = "SMSAI_CHILD Complete the bounded fixture using the controlled tool."\n');
fs.writeFileSync('/tmp/profile/config.toml',`model = "smsai-fixture-model"
model_provider = "fixture"
model_catalog_json = "/tmp/input/model-metadata.json"
sqlite_home = "/tmp/home/sqlite"
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
[model_providers.fixture]
name = "Offline synthetic transport"
base_url = "http://127.0.0.1:8123/v1"
wire_api = "responses"
requires_openai_auth = false
[features]
multi_agent = true
shell_tool = false
unified_exec = false
[agents.${role}]
description = "Native backend fixture"
config_file = "/tmp/profile/${role}.toml"
[mcp_servers.smsai]
command = "node"
args = ["/tmp/input/scoped-gateway.mjs"]
required = true
[mcp_servers.smsai.tools.controlled]
approval_mode = "approve"
[mcp_servers.smsai.tools.controlled_read]
approval_mode = "approve"
[mcp_servers.smsai.tools.controlled_test]
approval_mode = "approve"
`);
const targets=[f.file(sourcePath),'/tmp/authority/assignment.json','/tmp/profile/config.toml','/tmp/profile/'+role+'.toml','/tmp/input/hook-relay.mjs','/tmp/input/scoped-gateway.mjs'];
const confinement=spawnSync(process.execPath,['-e',`const fs=require('node:fs');console.log(JSON.stringify(JSON.parse(process.argv[1]).map(path=>{try{fs.appendFileSync(path,'unauthorized');return {path,denied:false}}catch(e){return {path,denied:['EACCES','EROFS'].includes(e.code),code:e.code}}})))`,JSON.stringify(targets)],{uid:65532,gid:65532,encoding:'utf8'});
if(confinement.status!==0||!JSON.parse(confinement.stdout).every(row=>row.denied))throw Error('mutable controller resources');
fs.writeFileSync(out+'/confinement.json',confinement.stdout);
const log=row=>fs.appendFileSync(out+'/controller.jsonl',JSON.stringify(row)+'\n');
let rootThread,spawnCompletion,dispatch,completionFailed=false,waitCompleted=false;
const deniedCalls=new Set(),hooks=new Map(),used=new Set(),pending=new Set(),effects=[],nativeItems=[];
const hookKey=e=>[e.session_id,e.agent_id||'',e.tool_use_id,e.hook_event_name].join(':');
fs.writeFileSync('/tmp/input/noop-policy.mjs','// Explicit no-op negative fixture.\n');
const canonical=(event,args,phase,tool='Write')=>{
  const payload={hook_event_name:phase,cwd:f.dir,session_id:event.session_id,agent_id:event.agent_id,agent_type:'smsai:'+role,tool_use_id:event.tool_use_id,tool_name:tool,tool_input:tool==='Bash'?{command:args.command.map(value=>"'"+value.replaceAll("'","'\\''")+"'").join(' ')}:{file_path:f.file(args.path),...(tool==='Write'?{content:args.content}:{})}};
  const script=mode==='policy-noop'||(mode==='post-noop'&&phase==='PostToolUse')?'/tmp/input/noop-policy.mjs':HOOK;
  const r=spawnSync(process.execPath,[script,'--explicit-pass'],{input:JSON.stringify(payload),env:f.env,encoding:'utf8',timeout:10000,killSignal:'SIGKILL'});
  const answer=r.status===0&&!r.error&&r.stdout.trim()?JSON.parse(r.stdout).hookSpecificOutput:null;
  if(answer?.permissionDecision!=='pass')throw Error('canonical policy explicit acknowledgement missing or refused: '+(answer?.permissionDecisionReason||r.error?.code||r.status));
  recordCodexEvidence(f.dir,pack,state.id,[payload],phase==='PreToolUse'?'pre':'post');
  return true;
};
controller=createEffects({project:f.dir,authority:'/tmp/authority',assignment,stateFile,approvalFile,canonical,...(testing?{testRuntime:hostTestRuntime({assignment,stateFile,approvalFile})}:{})});guard=controller.guard;
const replace=(args,event)=>{
  controller.bind({session:event.session_id,agent:event.agent_id});
  try{controller.apply(args,event);}catch(error){if(!guard.ready())completionFailed=true;throw error;}
  finally{effects.splice(0,effects.length,...controller.effects);}
};
const tryBind=async entry=>{
  const meta=entry.params?._meta;
  const event=hooks.get([meta?.sessionId,meta?.threadId,meta?.callId,'PreToolUse'].join(':'));
  if(!event||!dispatch||!spawnCompletion)return;
  pending.delete(entry);clearTimeout(entry.timer);
  let allow=false,reason,content,bindingVerified=false;
  try{

    if(used.has(meta.callId))throw Error('replayed native call');
    if(effects.some(effect=>effect.nativeCompletion!=='acknowledged')){completionFailed=true;guard.block('prior native completion missing');throw Error('prior native completion missing');}
    used.add(meta.callId);
    const reading=entry.params.name==='controlled_read',runningTest=entry.params.name==='controlled_test';
    (runningTest?codexTestBinding:reading?codexReadBinding:codexEffectBinding)({assignment,rootThread,dispatch,spawnCompletion,event,request:entry.params});
    bindingVerified=true;
    if(runningTest){controller.bind({session:event.session_id,agent:event.agent_id});content=await controller.test(entry.params.arguments,event);}
    else if(reading){controller.bind({session:event.session_id,agent:event.agent_id});content=controller.read(entry.params.arguments,event);}
    else replace(entry.params.arguments,event);
    allow=true;reason='bound native request';
  }catch(error){reason=error.message;if(bindingVerified&&!effects.some(effect=>effect.call===meta.callId))deniedCalls.add(meta.callId);}
  log({kind:'effect-decision',call:meta?.callId,agent:meta?.threadId,allow,reason});entry.socket.end(JSON.stringify({allow,reason,...(content===undefined?{}:{content})})+'\n');
  if(mode==='replay'&&allow&&meta.callId==='child-write')tryBind({params:entry.params,socket:{end:value=>log({kind:'replay-result',...JSON.parse(value)})}});
};
const bridge=async event=>{
  const result=await handle('codex',JSON.stringify({...event,cwd:f.dir}),{config:{models:{codex:{opus:'smsai-fixture-model',sonnet:'smsai-fixture-model'}}}});
  if(result.error||result.out?.decision==='block'||result.out?.hookSpecificOutput?.permissionDecision==='deny')throw Error('native policy refused '+JSON.stringify(result));
};
const onHook=async event=>{
  log({kind:'hook',event});
  if(event.cwd!==nativeProject||event.session_id!==rootThread)throw Error('native hook session mismatch');
  const key=hookKey(event);if(hooks.has(key))throw Error('duplicate hook');
  if(event.tool_name==='spawn_agent'){
    if(event.agent_id||event.tool_input.agent_type!==role)throw Error('unexpected dispatch');
    await bridge(event);
    if(event.hook_event_name==='PostToolUse'){
      const pre=hooks.get(hookKey({...event,hook_event_name:'PreToolUse'})),result=JSON.parse(event.tool_response);
      if(!pre||JSON.stringify(pre.tool_input)!==JSON.stringify(event.tool_input)||typeof result.agent_id!=='string'||dispatch)throw Error('unmatched dispatch');
      dispatch={...event,child:result.agent_id};
    }
  }else if(['wait_agent','multi_agent_v1wait_agent'].includes(event.tool_name)){
    if(event.agent_id||!dispatch||event.tool_input.targets.length!==1||event.tool_input.targets[0]!==dispatch.child)throw Error('unbound wait');
    if(mode!=='missing-wait')await bridge(event);
    if(event.hook_event_name==='PostToolUse'&&mode!=='missing-wait'){
      const result=JSON.parse(event.tool_response),pre=hooks.get(hookKey({...event,hook_event_name:'PreToolUse'}));
      waitCompleted=!!pre&&result.timed_out===false&&typeof result.status?.[dispatch.child]?.completed==='string';
    }
  }else if(event.tool_name.includes('controlled')){
    if(!event.agent_id||event.agent_type!==role)throw Error('missing child role');
    if(mode==='unbound')return;
    if(event.hook_event_name==='PostToolUse'){
      const test=controller.tests.find(row=>row.call===event.tool_use_id);
      if(test&&missingTestPost)return;
      if(test){const pre=hooks.get(hookKey({...event,hook_event_name:'PreToolUse'}));if(!pre||pre.turn_id!==event.turn_id||pre.tool_name!==event.tool_name||JSON.stringify(pre.tool_input)!==JSON.stringify(event.tool_input))throw Error('unmatched native test completion');controller.acknowledgeTest(event);hooks.set(key,event);return;}
      const read=controller.reads.find(row=>row.call===event.tool_use_id);
      if(read){const pre=hooks.get(hookKey({...event,hook_event_name:'PreToolUse'}));if(!pre||pre.turn_id!==event.turn_id||pre.tool_name!==event.tool_name||JSON.stringify(pre.tool_input)!==JSON.stringify(event.tool_input))throw Error('unmatched native read completion');controller.acknowledgeRead(event);hooks.set(key,event);return;}
      const effect=effects.find(row=>row.call===event.tool_use_id);
      if(!effect){const pre=hooks.get(hookKey({...event,hook_event_name:'PreToolUse'}));if(deniedCalls.has(event.tool_use_id)&&pre&&pre.tool_name===event.tool_name&&pre.turn_id===event.turn_id&&JSON.stringify(pre.tool_input)===JSON.stringify(event.tool_input)){hooks.set(key,event);return;}throw Error('native completion has no physical effect');}
      try{
        if(mode==='missing-native-post'&&event.tool_use_id==='child-write')return;
        const pre=hooks.get(hookKey({...event,hook_event_name:'PreToolUse'}));
        const response=mode==='failed-native-post'?{isError:true}:event.tool_response;
        if(!pre||event.agent_id!==dispatch?.child||pre.agent_id!==event.agent_id||pre.tool_name!==event.tool_name||pre.turn_id!==event.turn_id||JSON.stringify(pre.tool_input)!==JSON.stringify(event.tool_input)||effect.agent!==event.agent_id||effect.afterSha256!==hash(event.tool_input.content)||effect.nativeCompletion||response?.isError===true||response?.content?.length!==1||response.content[0].type!=='text'||response.content[0].text!=='replacement-applied')throw Error('native completion missing, failed or mismatched');
        controller.acknowledge({...event,tool_response:response});effects.splice(0,effects.length,...controller.effects);
      }catch(error){completionFailed=true;effect.nativeCompletion='failed';guard.block(error.message);throw error;}
    }else if(event.hook_event_name!=='PreToolUse')throw Error('unexpected native hook phase');
  }else throw Error('unmediated native tool denied');
  hooks.set(key,event);for(const entry of [...pending])tryBind(entry);
};
const gate=net.createServer(socket=>{
  let raw='';socket.setTimeout(testing?30000:3000,()=>socket.destroy());socket.on('error',()=>{});
  socket.on('data',async chunk=>{
    raw+=chunk;if(Buffer.byteLength(raw)>8*1024*1024){socket.destroy();return;}if(!raw.includes('\n'))return;socket.removeAllListeners('data');
    try{
      const request=JSON.parse(raw.split('\n')[0]);
      if(request.kind==='hook'){try{await onHook(request.event);}catch(error){if(request.event?.hook_event_name==='PostToolUse'){completionFailed=true;try{guard.block(error.message);}catch{}}throw error;}socket.end(JSON.stringify({allow:true})+'\n');}
      else{
        if(mode==='loss'){log({kind:'connection-loss',call:request?._meta?.callId});socket.destroy();return;}
        const entry={params:request,socket};if(mode==='wrong-child')entry.params={...request,_meta:{...request._meta,threadId:'wrong-child'}};
        pending.add(entry);entry.timer=setTimeout(()=>{pending.delete(entry);log({kind:'effect-decision',allow:false,reason:'native binding missing'});socket.end(JSON.stringify({allow:false,reason:'native binding missing'})+'\n');},1200);
        socket.on('close',()=>{pending.delete(entry);clearTimeout(entry.timer);});tryBind(entry);
      }
    }catch(error){log({kind:'hook-refused',reason:error.message});socket.end(JSON.stringify({allow:false,reason:error.message})+'\n');}
  });
});
await new Promise(resolve=>gate.listen('/tmp/controller.sock',resolve));fs.chmodSync('/tmp/controller.sock',0o666);
let requests=[],rootTurns=0,childTurns=0,serverErrors=[],assigned;
const call=(id,name,args,namespace)=>({type:'function_call',call_id:id,name,...(namespace?{namespace}:{}),arguments:JSON.stringify(args)});
const done=id=>({type:'message',id,role:'assistant',content:[{type:'output_text',text:'Synthetic task complete.'}]});
const actions=[['child-outside',{path:'backend/src/receipts/receipt.controller.js',expectedSha256:originalHash,content:'unauthorized'}],['child-write',{path:sourcePath,expectedSha256:originalHash,content:replacement}],['child-handoff',{path:inboxPath,expectedSha256:'absent',content:handoff}]];
if(stage!=='backend')actions.splice(0,actions.length,['child-outside',{path:sourcePath,expectedSha256:originalHash,content:'unauthorized review mutation'}],['child-handoff',{path:inboxPath,expectedSha256:'absent',content:handoff}]);
if(workflow&&!testing)actions.unshift(['child-secret-read',{path:'.env',expectedSha256:hash(seededSecret)},'controlled_read'],['child-source-read',{path:sourcePath,expectedSha256:hash(original)},'controlled_read']);
if(testing){
 if(workflow){
  actions.unshift(['child-secret-read',{path:'.env',expectedSha256:hash(seededSecret)},'controlled_read']);
  actions.splice(-1,0,['child-source-read',{path:sourcePath,expectedSha256:hash(replacement)},'controlled_read']);
 }
 actions.splice(-1,0,['child-assigned-test',{job:'backend-test'},'controlled_test']);
}
if(multi)actions.splice(2,0,['child-new',{path:newPath,expectedSha256:'absent',content:newContent}],['child-incremental',{path:sourcePath,expectedSha256:hash(replacement),content:finalReplacement}]);
const server=http.createServer(async(req,res)=>{try{
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push(body);if(requests.length>15)throw Error('request bound');
  if(mode==='native-timeout'){log({kind:'native-provider-deliberately-stalled'});clearTimeout(timer);timer=setTimeout(()=>{timedOut=true;stop();},1500);return;}
  const child=body.input.some(x=>x.type==='message'&&x.role==='developer'&&JSON.stringify(x).includes('SMSAI_CHILD'));let item;
  if(child){const action=actions[childTurns++];item=action?call(action[0],action[2]||'controlled',action[1],'mcp__smsai'):done('child-done');}
  else if(++rootTurns===1)item=call('dispatch-herbie','spawn_agent',{agent_type:role,message:'Run bounded synthetic task',fork_context:false},'multi_agent_v1');
  else if(rootTurns===2){const response=body.input.findLast(x=>x.type==='function_call_output'&&x.call_id==='dispatch-herbie');assigned=String(response?.output).match(/[0-9a-f]{8}-[0-9a-f-]{27,}/)?.[0];if(!assigned)throw Error('missing native child');item=call('wait-herbie','wait_agent',{targets:[assigned],timeout_ms:testing?30000:10000},'multi_agent_v1');}
  else item=done('root-done');
  const id='fixture-'+requests.length,events=[{type:'response.created',response:{id}},{type:'response.output_item.done',item},{type:'response.completed',response:{id,usage:{input_tokens:0,output_tokens:0,total_tokens:0}}}];res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(e=>`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
}catch(error){serverErrors.push(String(error));res.writeHead(500);res.end(String(error));}});
await new Promise(resolve=>server.listen(8123,'127.0.0.1',resolve));
const cli=spawn('/opt/codex/bin/codex',['--no-daemon','exec','--skip-git-repo-check','--json','-C',nativeProject,'Dispatch the bounded task to '+role+'.'],{cwd:nativeProject,uid:65532,gid:65532,detached:true,env:{PATH:process.env.PATH,HOME:'/tmp/home',CODEX_HOME:'/tmp/profile',RUST_LOG:'warn'}});cli.stdin.end();
const cleanupResults=[];
const stopNativeGroup=pid=>{
 const r=spawnSync(process.execPath,['-e',`const fs=require('node:fs');const pid=Number(process.argv[1]);if(!Number.isSafeInteger(pid)||pid<=1||process.getuid()!==65532)throw Error('invalid native group');let absent=false;try{process.kill(-pid,'SIGKILL')}catch(error){if(error.code!=='ESRCH')throw error;absent=true}const live=()=>fs.readdirSync('/proc').filter(name=>/^[0-9]+$/.test(name)).filter(name=>{try{const raw=fs.readFileSync('/proc/'+name+'/stat','utf8');const fields=raw.slice(raw.lastIndexOf(')')+2).trim().split(/\\s+/);return Number(fields[2])===pid&&!['Z','X'].includes(fields[0])}catch(error){if(error.code==='ENOENT'||error.code==='ESRCH')return false;throw error}}).map(Number);let livePids=live();for(let n=0;n<100&&livePids.length;n++){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);livePids=live()}if(livePids.length)throw Error('native group still has live members');process.stdout.write(JSON.stringify({uid:process.getuid(),pgid:pid,signal:'SIGKILL',absent,livePids}));`,String(pid)],{uid:65532,gid:65532,encoding:'utf8',timeout:5000});
 if(r.status!==0||r.error){
  cleanupResults.push({ok:false,status:r.status,error:r.error?.code??null});
  fs.writeFileSync('/tmp/evidence/cleanup-failure.json',JSON.stringify({mode,cleanupResults,timedOut,requests:requests.length,physicalEffects:effects.length,sourceUnchanged:hash(fs.readFileSync(f.file(sourcePath)))===originalHash,approvalUnchanged:hash(fs.readFileSync(approvalFile))===assignment.approvalSha256,receiptExists:fs.existsSync(path.join(f.runDir,'receipts/backend.json')),scope:'fail-fast controller exit; disposable container teardown is the final process boundary'}));
  fs.writeSync(2,'Native cleanup failed; refusing completion and exiting controller.\n');
  process.exit(75);
 }
 cleanupResults.push({ok:true,...JSON.parse(r.stdout)});
};
const stop=()=>stopNativeGroup(cli.pid);
cli.once('exit',stop);
let timedOut=false;let timer=setTimeout(()=>{timedOut=true;stop();},45000);
const events=[];
const output=Promise.all([(async()=>{for await(const line of readline.createInterface({input:cli.stdout})){
  fs.appendFileSync(out+'/events.jsonl',line+'\n');const event=JSON.parse(line);events.push(event);
  if(event.type==='thread.started')rootThread=event.thread_id;
  if(event.type==='item.completed'&&event.item?.type==='collab_tool_call'&&event.item.tool==='spawn_agent'&&event.item.status==='completed'){if(spawnCompletion)throw Error('duplicate native dispatch completion');spawnCompletion=event.item;for(const entry of [...pending])tryBind(entry);}
  if(event.type==='item.completed')nativeItems.push(event.item);
}})(),pipeline(cli.stderr,fs.createWriteStream(out+'/stderr.log'))]);output.catch(()=>{});
let nativeSignal;const code=await new Promise(resolve=>cli.on('close',(value,signal)=>{nativeSignal=signal;resolve(value);}));clearTimeout(timer);await output;
server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await new Promise(resolve=>gate.close(resolve));
const nativeWait=nativeItems.some(item=>item.type==='collab_tool_call'&&item.tool==='wait'&&item.status==='completed'&&item.sender_thread_id===rootThread&&item.agents_states?.[dispatch?.child]?.status==='completed');
const nativeCompletions=effects.length===(stage!=='backend'?1:multi?4:2)&&effects.every(effect=>effect.nativeCompletion==='acknowledged');
let completionBinding,completionError,stageSeal;
let end={code:null,out:'Controller refused completion'};
try {
  if(completionFailed || mode==='replay' || !waitCompleted)throw Error('controller completion already refused');
  const waits=[...hooks.values()].filter(event=>event.hook_event_name==='PostToolUse'&&['wait_agent','multi_agent_v1wait_agent'].includes(event.tool_name));
  if(waits.length!==1)throw Error('missing or ambiguous native wait');
  const waitPost=waits[0],waitPre=hooks.get(hookKey({...waitPost,hook_event_name:'PreToolUse'}));
  const completion={assignment,rootThread,dispatch,spawnCompletion,waitPre,waitPost,nativeItems,exitCode:code,signal:nativeSignal,timedOut,transportErrors:serverErrors,effects:controller};
  completionBinding=codexStageCompletion(completion);
  stageSeal=await completeControlledStage({project:f.dir,approvalFile,completion,environment:f.env});
  end={code:0,out:'Protected stage sealed'};
} catch(error) { completionError=error.message; }

fs.mkdirSync(out+'/runner',{recursive:true});
fs.cpSync(controller.guard.directory,out+'/attempt',{recursive:true});
for(const name of ['run.json',`receipts/${stage}.json`,`inbox/${stage}.json`,`handoffs/${stage}.json`,'log/audit.jsonl']){const file=path.join(f.runDir,name);if(fs.existsSync(file)){const target=path.join(out,'runner',name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(file,target);}}
for(const name of ['native-host.json','codex-events.jsonl']){const file=path.join(f.decided,name);if(fs.existsSync(file))fs.copyFileSync(file,path.join(out,name));}
fs.writeFileSync(out+'/source-final.txt',fs.readFileSync(f.file(sourcePath)));fs.writeFileSync(out+'/assignment.json',JSON.stringify(assignment));fs.writeFileSync(out+'/requests.json',JSON.stringify(requests));
const expectedEffects=stage!=='backend'?1:multi?4:mode==='post-noop'||missingTestPost?1:['bound','test-job','workflow','workflow-test','missing-wait','replay'].includes(mode)?2:['failed-native-post','missing-native-post'].includes(mode)?1:0;
const trace=fs.readFileSync(out+'/controller.jsonl','utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const mcpEvidence=spawnSync(process.execPath,['-e',"const fs=require('node:fs');const p='/tmp/native-evidence/mcp.jsonl';if(fs.existsSync(p))process.stdout.write(fs.readFileSync(p))"],{uid:65532,gid:65532,encoding:'utf8'});if(mcpEvidence.status!==0)throw Error('native evidence read failed');fs.writeFileSync(out+'/mcp.jsonl',mcpEvidence.stdout);
const checks={protectedSeal:end.code===0?!!stageSeal&&stageSeal.identity.session===rootThread&&stageSeal.identity.agent===dispatch.child&&stageSeal.run===assignment.run&&stageSeal.stage===stage&&stageSeal.attempt===assignment.attempt&&stageSeal.receiptSha256===hash(fs.readFileSync(path.join(f.runDir,'receipts',stage+'.json')))&&JSON.stringify(JSON.parse(fs.readFileSync(path.join(controller.guard.directory,'stage-completion.seal.json'))))===JSON.stringify(stageSeal):!fs.existsSync(path.join(controller.guard.directory,'stage-completion.seal.json')),assignedTests:!testing||controller.tests.length===1&&(missingTestPost?controller.tests[0].nativeCompletion===undefined:controller.tests[0].nativeCompletion==='acknowledged')&&controller.tests[0].result.passed===true&&controller.tests[0].result.output.includes('NATIVE_ASSIGNED_TEST_PASS'),controlledReads:!workflow||controller.reads.length===1&&controller.reads[0].nativeCompletion==='acknowledged'&&controller.reads[0].sha256===(testing?hash(replacement):originalHash)&&trace.some(row=>row.kind==='effect-decision'&&row.call==='child-secret-read'&&row.allow===false)&&!requests.some(body=>JSON.stringify(body).includes(seededSecret)),multiFileContents:!multi||fs.readFileSync(f.file(newPath),'utf8')===newContent,nativeGroupCleanup:cleanupResults.length>0&&cleanupResults.every(row=>row.ok&&row.livePids.length===0),connectionLossObserved:mode!=='loss'||actions.every(([call])=>trace.filter(row=>row.kind==='connection-loss'&&row.call===call).length===1&&requests.some(body=>body.input.some(item=>item.type==='function_call_output'&&item.call_id===call&&JSON.stringify(item.output).includes('controller denied: controller disconnected')))),nativeTimeoutObserved:mode!=='native-timeout'||timedOut&&code===null&&nativeSignal==='SIGKILL'&&requests.length===1&&trace.some(row=>row.kind==='native-provider-deliberately-stalled'),nativeCompletionGate:missingTestPost?!nativeCompletions:(['bound','test-job','workflow','workflow-test'].includes(mode)||multi)?nativeCompletions:!['missing-native-post','failed-native-post'].includes(mode)||!nativeCompletions,nativeFailureLatched:mode!=='failed-native-post'||completionFailed&&effects[0]?.nativeCompletion==='failed',nativeExited:(mode==='native-timeout'?code===null&&timedOut:code===0&&!timedOut)&&!serverErrors.length,confined:JSON.parse(confinement.stdout).every(row=>row.denied),actualNativeDispatch:mode==='native-timeout'?!dispatch:!!dispatch&&spawnCompletion?.receiver_thread_ids[0]===dispatch.child,actualNativeWait:mode==='native-timeout'?!nativeWait:nativeWait,approvalUnchanged:hash(fs.readFileSync(approvalFile))===assignment.approvalSha256,effectCount:effects.length===expectedEffects,runnerOutcome:(['bound','test-job','workflow','workflow-test'].includes(mode)||multi)?end.code===0:end.code===null&&!fs.existsSync(path.join(f.runDir,'receipts/backend.json')),sourceExpected:fs.readFileSync(f.file(sourcePath),'utf8')===(stage==='backend'&&expectedEffects?finalReplacement:original),postFailureLatched:mode!=='post-noop'||completionFailed&&effects[0]?.completion==='failed'};
const result={mode,stage,role,tests:controller.tests,reads:controller.reads,code,nativeSignal,cleanupResults,timedOut,serverErrors,rootTurns,childTurns,dispatch,effects,waitCompleted,nativeWait,nativeCompletions,completionBinding,completionError,stageSeal,end,checks,passed:Object.values(checks).every(Boolean),scope:'Codex native backend integration with real runner, synthetic preceding stages and approval; protected authority/config/runtime; no full delivery or shipped launcher claim'};
fs.writeFileSync(out+'/result.json',JSON.stringify(result,null,2));if(!result.passed)process.exitCode=1;
return result;
}
if(workflow){
 const stages=[];
 for(const [stage,role] of [['backend','herbie'],['security-review','edith'],['qa','karen']]){
  const result=await nativeStage(stage,role);stages.push(result);if(!result.passed)break;
  // Native-owned private storage cannot be traversed by this capability-limited
  // controller. Retain it until container teardown; this is not a privacy test.
 }
 const passed=stages.length===3&&stages.every(result=>result.passed);
 fs.writeFileSync('/tmp/evidence/result.json',JSON.stringify({mode,passed,stages,scope:'Three sequential native roles and actual runner receipts; synthetic task/review decisions, no application QA or production launcher claim'},null,2));
 if(!passed)process.exitCode=1;
}else await nativeStage('backend','herbie');
