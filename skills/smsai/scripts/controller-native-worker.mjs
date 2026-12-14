// Internal fixed Docker entrypoint; not a host activation or provider adapter.
// Only the protected controller can reach the exported project and authority.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import readline from 'node:readline';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {handle,fixedTier} from '../../../hooks/bridge.mjs';
import {recordCodexEvidence} from './codex-evidence.mjs';
import {createEffects} from './controller-effects.mjs';
import {codexEffectBinding,codexReadBinding,codexTestBinding} from './controller-codex.mjs';
import {completeControlledStage} from './controller-stage.mjs';
const runtime='/opt/smsai',scripts=runtime+'/skills/smsai/scripts',nativeProject='/tmp/native-project';
const hash=value=>createHash('sha256').update(value).digest('hex');
const status=fs.readFileSync('/proc/self/status','utf8');
if(process.getuid()!==0||!/^CapEff:\s*0*c0$/m.test(status)||!/^NoNewPrivs:\s*1$/m.test(status)||fs.existsSync('/var/run/docker.sock'))throw Error('unsupported controller confinement');
const version=spawnSync('/opt/codex/bin/codex',['--version'],{uid:65532,gid:65532,env:{PATH:process.env.PATH,HOME:'/tmp'},encoding:'utf8',timeout:15000,maxBuffer:65536});
if(version.status!==0||version.stdout.trim()!=='codex-cli 0.175.0')throw Error('unsupported native version');
const spec=JSON.parse(fs.readFileSync('/opt/input/spec.json','utf8'));
const {project,authority,assignment,approvalFile,environment,timeoutMs}=spec;
if(!['foreground-synthetic-export','foreground-synthetic-host','foreground-controlled'].includes(spec.mode)||(spec.mode!=='foreground-controlled'&&assignment.testJobs?.length))throw Error('unsupported native worker mode or test runtime');
const controlled=spec.mode==='foreground-controlled',live=controlled||spec.mode==='foreground-synthetic-host';
let frameId=0;const replies=new Map();
const hostInput=live?readline.createInterface({input:process.stdin}):null;
hostInput?.on('line',line=>{try{if(Buffer.byteLength(line)>2097152)throw Error('host response limit');const reply=JSON.parse(line),entry=replies.get((reply.channel??'smsai-live-v1')+':'+reply.id);if(!entry)throw Error('unmatched host response');replies.delete((reply.channel??'smsai-live-v1')+':'+reply.id);clearTimeout(entry.timer);reply.allow===true?entry.resolve(reply.result):entry.reject(Error(reply.reason||'host refused'));}catch(error){for(const entry of replies.values()){clearTimeout(entry.timer);entry.reject(error);}replies.clear();}});
let providerFrameId=0;
const hostCall=(kind,payload,provider=false,budget=2200)=>!live?Promise.resolve({}):new Promise((resolve,reject)=>{
  const channel=provider?'smsai-provider-v1':'smsai-live-v1',id=provider?++providerFrameId:++frameId,key=channel+':'+id,raw=JSON.stringify({channel,id,...(provider?{body:payload}:{kind,payload})});
  if(Buffer.byteLength(raw)>2097152)return reject(Error('host frame limit'));
  const timer=setTimeout(()=>{replies.delete(key);reject(Error('live host response timeout'));},provider?32000:budget);replies.set(key,{resolve,reject,timer});process.stdout.write(raw+'\n');
});
// The host creates this bounded manifest before Docker starts. No archive or
// child pathname is extracted. All exported files remain controller-owned.
for(const row of spec.snapshot){
  if(row.type==='directory'){if(!row.path.startsWith('/tmp/')||row.path.split('/').includes('..'))throw Error('unsafe snapshot directory');fs.mkdirSync(row.path,{recursive:true,mode:0o700});continue;}
  if(!row.path.startsWith('/tmp/')||row.path.split('/').includes('..')||hash(Buffer.from(row.content,'base64'))!==row.sha256)throw Error('unsafe snapshot');
  fs.mkdirSync(path.dirname(row.path),{recursive:true,mode:0o700});
  fs.writeFileSync(row.path,Buffer.from(row.content,'base64'),{flag:'wx',mode:row.mode});fs.chmodSync(row.path,row.mode);
}
for(const dir of controlled?[]:[project,authority,environment.HOME,environment.AGENT_TEAM_STATE,environment.AGENT_TEAM_RECORDS])fs.mkdirSync(dir,{recursive:true,mode:0o700});
const env={...environment,PATH:process.env.PATH,CLAUDE_PROJECT_DIR:project,LANG:'C.UTF-8'};
const stateFile=path.join(project,'.agent-team/runs/enterprise-software-engineering-team',assignment.run,'run.json');
const runDir=path.dirname(stateFile);
if(!controlled)Object.assign(process.env,env);
const canonical=(event,args,phase,tool='Write')=>{
  const payload={hook_event_name:phase,cwd:project,session_id:event.session_id,agent_id:event.agent_id,agent_type:'smsai:'+assignment.role,tool_use_id:event.tool_use_id,tool_name:tool,tool_input:{file_path:path.join(project,args.path),...(tool==='Write'?{content:args.content}:{})}};
  const result=spawnSync(process.execPath,[runtime+'/hooks/policy.mjs','--explicit-pass'],{input:JSON.stringify(payload),env,encoding:'utf8',timeout:10000,maxBuffer:262144,killSignal:'SIGKILL'});
  let answer;try{answer=JSON.parse(result.stdout).hookSpecificOutput;}catch{}
  if(result.status!==0||result.error||answer?.permissionDecision!=='pass')throw Error('canonical policy did not explicitly acknowledge');
  recordCodexEvidence(project,'enterprise-software-engineering-team',assignment.run,[payload],phase==='PreToolUse'?'pre':'post');return true;
};
const controller=controlled?null:createEffects({project,authority,assignment,stateFile,approvalFile,canonical});
const hooks=new Map(),used=new Set(),pending=new Set(),sockets=new Set(),nativeItems=[],errors=[];
let rootThread,dispatch,spawnCompletion,failed=false;
const key=e=>[e.session_id,e.agent_id||'',e.tool_use_id,e.hook_event_name].join(':');
const latch=message=>{if(failed)return;failed=true;errors.push(message);controller?.guard.block(message);};
const bridge=async event=>{
  if(controlled)return;
  const result=await handle('codex',JSON.stringify({...event,cwd:project}),{config:{models:{codex:{opus:'smsai-fixture-model',sonnet:'smsai-fixture-model'}}}});
  if(result.error||result.out?.decision==='block'||result.out?.hookSpecificOutput?.permissionDecision==='deny')throw Error('native dispatch/wait policy refused '+event.hook_event_name+' '+event.tool_name+': '+JSON.stringify({error:result.error,decision:result.out}).slice(-2048));
};
const bind=async entry=>{
  if(entry.binding)return;
  const meta=entry.params?._meta,event=hooks.get([meta?.sessionId,meta?.threadId,meta?.callId,'PreToolUse'].join(':'));
  if(!event||!dispatch||!spawnCompletion)return;
  entry.binding=true;pending.delete(entry);clearTimeout(entry.timer);
  try{
    if(used.size>=512||failed||used.has(meta.callId)||!controlled&&controller.effects.some(row=>row.nativeCompletion!=='acknowledged'))throw Error('blocked or replayed native effect');
    used.add(meta.callId);
    const reading=entry.params.name==='controlled_read',testing=entry.params.name==='controlled_test';if(testing&&!controlled)throw Error('test runtime requires controlled mode');
    (testing?codexTestBinding:reading?codexReadBinding:codexEffectBinding)({assignment,rootThread,dispatch,spawnCompletion,event,request:entry.params},false,testing?(assignment.testJobs?.find(job=>job.id===entry.params.arguments.job)?.timeoutMs??0)+70000:2200);
    if(!controlled)controller.bind({session:event.session_id,agent:event.agent_id});
    const content=controlled?null:reading?controller.read(entry.params.arguments,event):controller.apply(entry.params.arguments,event);
    const hostResult=await hostCall('effect',{rootThread,dispatch,spawnCompletion,request:entry.params},false,testing?(assignment.testJobs?.find(job=>job.id===entry.params.arguments.job)?.timeoutMs??0)+70000:2200);
    if(reading&&live&&!controlled&&hostResult.content!==content)throw Error('host/export read mismatch');
    entry.socket.end(JSON.stringify({allow:true,...(reading||testing?{content:controlled?hostResult.content:content}:{})})+'\n');
  }catch(error){if(live)latch(error.message);entry.socket.end(JSON.stringify({allow:false,reason:error.message})+'\n');}
};
const onHook=async event=>{
  if(failed||event.cwd!==nativeProject||event.session_id!==rootThread||!['PreToolUse','PostToolUse'].includes(event.hook_event_name))throw Error('native hook identity or phase mismatch');
  if(hooks.size>=2048)throw Error('native hook count limit');
  if(hooks.has(key(event)))throw Error('duplicate native hook');
  if(event.tool_name==='spawn_agent'){
    if(event.agent_id||event.tool_input?.agent_type!==assignment.role)throw Error('unexpected native dispatch');
    await bridge(event);
    if(event.hook_event_name==='PostToolUse'){
      const pre=hooks.get(key({...event,hook_event_name:'PreToolUse'})),result=JSON.parse(event.tool_response);
      if(!pre||JSON.stringify(pre.tool_input)!==JSON.stringify(event.tool_input)||typeof result.agent_id!=='string'||dispatch)throw Error('unmatched native dispatch');
      dispatch={...event,child:result.agent_id};
    }
  }else if(['wait_agent','multi_agent_v1wait_agent'].includes(event.tool_name)){
    if(event.agent_id||!dispatch||JSON.stringify(event.tool_input?.targets)!==JSON.stringify([dispatch.child]))throw Error('unbound native wait');
    await bridge(event);
  }else if(event.tool_name.includes('controlled')){
    if(!event.agent_id||event.agent_type!==assignment.role)throw Error('missing native child role');
    if(event.hook_event_name==='PostToolUse'){
      const pre=hooks.get(key({...event,hook_event_name:'PreToolUse'}));
      if(!pre||pre.agent_id!==event.agent_id||event.agent_id!==dispatch?.child||pre.turn_id!==event.turn_id||pre.tool_name!==event.tool_name||JSON.stringify(pre.tool_input)!==JSON.stringify(event.tool_input))throw Error('unmatched native effect completion');
      if(!controlled&&controller.reads.some(row=>row.call===event.tool_use_id))controller.acknowledgeRead(event);
      else if(!controlled)controller.acknowledge(event);
    }
  }else throw Error('unmediated native tool');
  await hostCall('hook',{event});
  hooks.set(key(event),event);for(const entry of [...pending])bind(entry);
};
const gate=net.createServer(socket=>{
  if(sockets.size>=16){socket.destroy();return;}sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
  let raw='';socket.setTimeout(3000,()=>socket.destroy());
  socket.on('data',async chunk=>{
    raw+=chunk;if(Buffer.byteLength(raw)>1048576){latch('native request limit');socket.destroy();return;}
    if(!raw.includes('\n'))return;socket.removeAllListeners('data');
    try{
      const request=JSON.parse(raw.split('\n')[0]);if(controlled&&request.name==='controlled_test')socket.setTimeout((assignment.testJobs?.find(job=>job.id===request.arguments?.job)?.timeoutMs??0)+70000,()=>socket.destroy());
      if(request.kind==='hook'){await onHook(request.event);socket.end('{"allow":true}\n');}
      else{const entry={params:request,socket};pending.add(entry);entry.timer=setTimeout(()=>{pending.delete(entry);socket.end('{"allow":false,"reason":"native binding missing"}\n');},1200);socket.on('close',()=>{pending.delete(entry);clearTimeout(entry.timer);});bind(entry);}
    }catch(error){latch(error.message);socket.end(JSON.stringify({allow:false,reason:error.message})+'\n');}
  });
});
process.setegid(65532);
try{await new Promise((resolve,reject)=>{gate.once('error',reject);gate.listen('/tmp/controller.sock',resolve);});}finally{process.setegid(0);}
fs.chmodSync('/tmp/controller.sock',0o660);
fs.mkdirSync(nativeProject,{mode:0o755});fs.mkdirSync('/tmp/profile',{mode:0o755});fs.chmodSync('/tmp/profile',0o777);
const setup=spawnSync(process.execPath,['-e',"const fs=require('node:fs');for(const p of ['/tmp/native-home','/tmp/profile/sessions','/tmp/profile/tmp','/tmp/profile/log','/tmp/profile/.tmp','/tmp/profile/thread-writer-locks'])fs.mkdirSync(p,{mode:0o700});fs.writeFileSync('/tmp/profile/installation_id','smsai-synthetic',{mode:0o644})"],{uid:65532,gid:65532,timeout:1000});
fs.chmodSync('/tmp/profile',0o755);
const transportSetup=spawnSync(process.execPath,['-e',"require('node:fs').mkdirSync('/tmp/transport-home',{mode:0o700})"],{uid:65533,gid:65533,timeout:1000});
if(setup.status!==0||transportSetup.status!==0)throw Error('native identity setup failed');
const rc=JSON.parse(fs.readFileSync(scripts+'/run-config.json'));
const roleTier=fixedTier(assignment.role,rc),roleModel=controlled?spec.models[roleTier]:'smsai-fixture-model';
const publicAssignment={stage:assignment.stage,role:assignment.role,files:assignment.files??[{path:assignment.path,expectedSha256:assignment.expectedSha256}],readFiles:assignment.readFiles??[],inboxPath:assignment.inboxPath,...(controlled?{testJobs:(assignment.testJobs??[]).map(({id,timeoutMs})=>({id,timeoutMs}))}:{})};
const roleInstructions=controlled?fs.readFileSync(runtime+'/agents/'+assignment.role+'.md','utf8')+'\n'+fs.readFileSync(runtime+'/skills/smsai/stages/'+assignment.stage+'.md','utf8')+'\nOnly controlled/controlled_read/controlled_test MCP tools are available. Run all assigned test job IDs through controlled_test; job commands are parent-owned. Host files are absent from this isolated workspace. Read only the explicit readFiles manifest through controlled_read. Write exact assigned files and then the required handoff. Do not run shell or other tools. Trusted task: '+spec.task+'\nPublic assignment: '+JSON.stringify(publicAssignment):'SMSAI_CHILD Complete only the bounded assigned task through controlled tools.';
fs.writeFileSync('/tmp/profile/'+assignment.role+'.toml','model = '+JSON.stringify(roleModel)+'\ndeveloper_instructions = '+JSON.stringify(roleInstructions)+'\n');
if(controlled)fs.writeFileSync('/tmp/profile/models.json',spec.catalog,{mode:0o644});
fs.writeFileSync('/tmp/profile/config.toml',`model = "${controlled?spec.models.opus:'smsai-fixture-model'}"
model_provider = "synthetic"
model_catalog_json = "${controlled?'/tmp/profile/models.json':scripts+'/controller-native-model.json'}"
sqlite_home = "/tmp/native-home/sqlite"
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
[model_providers.synthetic]
name = "${controlled?'Protected parent transport':'Offline synthetic transport'}"
base_url = "http://127.0.0.1:8123/v1"
wire_api = "responses"
requires_openai_auth = false
[features]
multi_agent = true
shell_tool = false
unified_exec = false
[agents.${assignment.role}]
description = "Assigned synthetic stage"
config_file = "/tmp/profile/${assignment.role}.toml"
[mcp_servers.smsai]
command = "node"
args = ["${scripts}/controller-native-gateway.mjs"${controlled?', "--controlled"':''}]
tool_timeout_sec = ${controlled?370:3}
required = true
[mcp_servers.smsai.tools.controlled]
approval_mode = "approve"
[mcp_servers.smsai.tools.controlled_read]
approval_mode = "approve"
${controlled?'[mcp_servers.smsai.tools.controlled_test]\napproval_mode = "approve"':''}
`);
// Test transport is a different UID and cannot forge hooks or read authority.
const transport=spawn(process.execPath,controlled?[scripts+'/controller-provider.mjs','--worker-proxy']:['/opt/synthetic-transport.mjs'],{uid:65533,gid:65533,detached:true,env:{PATH:process.env.PATH,HOME:'/tmp/transport-home'},stdio:['ignore','pipe','pipe',...(controlled?['pipe']:[])]});
if(controlled){
  const ipc=transport.stdio[3];let count=0,pendingProviders=0;
  readline.createInterface({input:ipc}).on('line',async line=>{
    try{
      if(Buffer.byteLength(line)>2097152||++count>32||++pendingProviders>2)throw Error('provider proxy bound');const request=JSON.parse(line);
      if(!Number.isInteger(request.id)||request.id!==count)throw Error('provider proxy identity');
      const result=await hostCall(null,request.body,true);ipc.write(JSON.stringify({id:request.id,allow:true,result})+'\n');
    }catch{latch('protected provider unavailable');ipc.destroy();}finally{pendingProviders--;}
  });
  ipc.on('error',()=>latch('protected provider channel failed'));
}
const cleanup=[];
const stop=(child,uid)=>{
  if(!child.pid)throw Error('owned process not started');
  const result=spawnSync(process.execPath,['-e',`const fs=require('node:fs'),pid=Number(process.argv[1]);if(pid<=1)throw Error('invalid group');try{process.kill(-pid,'SIGKILL')}catch(e){if(e.code!=='ESRCH')throw e}const live=()=>fs.readdirSync('/proc').filter(n=>/^\\d+$/.test(n)).filter(n=>{try{const s=fs.readFileSync('/proc/'+n+'/stat','utf8'),f=s.slice(s.lastIndexOf(')')+2).split(/\\s+/);return Number(f[2])===pid&&!['Z','X'].includes(f[0])}catch(e){if(['ENOENT','ESRCH'].includes(e.code))return false;throw e}});let p=live();for(let i=0;i<100&&p.length;i++){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);p=live()}if(p.length)throw Error('live group remains');console.log(JSON.stringify({uid:process.getuid(),pgid:pid,livePids:p}))`,String(child.pid)],{uid,gid:uid,encoding:'utf8',timeout:3000,maxBuffer:65536});
  if(result.status!==0||result.error)throw Error('owned native process cleanup unresolved');cleanup.push(JSON.parse(result.stdout));
};
let cli,timedOut=false,code,signal;
try{
  await new Promise((resolve,reject)=>{let raw='';const timer=setTimeout(()=>reject(Error('synthetic transport not ready')),5000);transport.once('error',reject);transport.once('exit',()=>reject(Error('synthetic transport exited')));transport.stdout.on('data',chunk=>{raw+=chunk;if(raw==='READY\n'){clearTimeout(timer);resolve();}else if(raw.length>64){clearTimeout(timer);reject(Error('invalid synthetic transport startup'));}});});
  let transportBytes=0;transport.stderr.on('data',chunk=>{transportBytes+=chunk.length;if(transportBytes>65536)latch('synthetic transport output limit');});
  cli=spawn('/opt/codex/bin/codex',['--no-daemon','exec','--skip-git-repo-check','--json','-C',nativeProject,controlled?'Dispatch exactly one bounded task to '+assignment.role+' and wait for its completion. Task: '+spec.task+' Public assignment: '+JSON.stringify(publicAssignment):'Dispatch the bounded task to '+assignment.role+'.'],{cwd:nativeProject,uid:65532,gid:65532,detached:true,env:{PATH:process.env.PATH,HOME:'/tmp/native-home',CODEX_HOME:'/tmp/profile',RUST_LOG:'warn'},stdio:['ignore','pipe','pipe']});
  const stopBounded=()=>{try{stop(cli,65532);}catch(error){fs.writeSync(2,error.message+'\n');process.exit(75);}};
  let outputBytes=0;const timer=setTimeout(()=>{timedOut=true;stopBounded();},timeoutMs);
  const output=(async()=>{for await(const line of readline.createInterface({input:cli.stdout})){
    outputBytes+=Buffer.byteLength(line);if(outputBytes>4194304)throw Error('native output limit');const event=JSON.parse(line);
    if(event.type==='thread.started'){if(rootThread)throw Error('duplicate native root');rootThread=event.thread_id;}
    if(event.type==='item.completed'){if(!controlled||event.item?.type==='collab_tool_call')nativeItems.push(event.item);if(event.item?.type==='collab_tool_call'&&event.item.tool==='spawn_agent'&&event.item.status==='completed'){if(spawnCompletion)throw Error('duplicate native dispatch');spawnCompletion=event.item;for(const entry of [...pending])bind(entry);}}
  }})();output.catch(error=>{latch(error.message);stopBounded();});
  cli.stderr.on('data',chunk=>{outputBytes+=chunk.length;if(outputBytes>4194304){latch('native output limit');stopBounded();}});
  [code,signal]=await new Promise((resolve,reject)=>{cli.once('error',reject);cli.once('close',(c,s)=>resolve([c,s]));});clearTimeout(timer);await output;
}finally{
  if(cli)stop(cli,65532);stop(transport,65533);
  for(const entry of pending)clearTimeout(entry.timer);for(const socket of sockets)socket.destroy();await new Promise(resolve=>gate.close(resolve));hostInput?.close();
}
if(failed)throw Error('native mediation failed: '+errors.join('; '));
const waits=[...hooks.values()].filter(event=>event.hook_event_name==='PostToolUse'&&['wait_agent','multi_agent_v1wait_agent'].includes(event.tool_name));
if(waits.length<1||waits.length>(controlled?32:1))throw Error('missing native wait');const waitPost=waits.at(-1),waitPre=hooks.get(key({...waitPost,hook_event_name:'PreToolUse'}));
const completion={assignment,rootThread,dispatch,spawnCompletion,waitPre,waitPost,nativeItems,exitCode:code,signal,timedOut,transportErrors:errors,effects:controller};
if(controlled){
  hostInput?.close();process.stdout.write(JSON.stringify({scope:'protected-native-channel',assignment,native:{rootThread,dispatch,spawnCompletion,waitPre,waitPost,nativeItems,exitCode:code,signal,timedOut,transportErrors:errors},cleanup})+'\n');
}else{
const seal=await completeControlledStage({project,approvalFile,completion,environment:env});
const receipt=fs.readFileSync(path.join(runDir,'receipts',assignment.stage+'.json'),'utf8');
const artifacts={};for(const name of fs.readdirSync(controller.guard.directory).filter(name=>/^(?:assignment|stage-completion\.(?:intent|seal)|[a-f0-9]{64}\.(?:claim|done))\.json$/.test(name))){const file=path.join(controller.guard.directory,name);if(fs.existsSync(file))artifacts[name]=fs.readFileSync(file,'utf8');}
const files=[...new Set([...controller.effects.map(row=>row.path)])].map(relative=>({path:relative,content:fs.readFileSync(path.join(project,relative),'utf8')}));
const native={rootThread,dispatch,spawnCompletion,waitPre,waitPost,nativeItems:nativeItems.filter(item=>item?.type==='collab_tool_call'),exitCode:code,signal,timedOut,transportErrors:errors};
const result={version:1,scope:'disposable-export-only',assignment,seal,receipt,artifacts,files,cleanup,native};
hostInput?.close();
const raw=JSON.stringify(result);if(Buffer.byteLength(raw)>8388608)throw Error('retained result limit');process.stdout.write(raw+'\n');

}
