// Live trusted-parent endpoint. Frames are accepted only from the fixed protected
// worker's private Docker stdio, never from project files or model tool output.
// Native success is released after host effects; native Post acknowledges those
// effects while the native process is alive. No exported receipt is adopted.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import {normalizeEvents} from '../../../adapters/codex.mjs';
import {withTier} from '../../../hooks/bridge.mjs';
import {recordCodexEvidence} from './codex-evidence.mjs';
import {checkControlledApproval} from './controller-bootstrap.mjs';
import {createEffects} from './controller-effects.mjs';
import {codexEffectBinding,codexReadBinding,codexTestBinding} from './controller-codex.mjs';
import {runIsolatedTest} from './controller-test.mjs';
import {completeControlledStage} from './controller-stage.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const config=JSON.parse(fs.readFileSync(new URL('./run-config.json',import.meta.url)));
const hash=value=>createHash('sha256').update(value).digest('hex');

export function createHostChannel({project,authority,assignment,approvalFile,environment,signal,controlled=false,testRuntime,models={opus:'smsai-fixture-model',sonnet:'smsai-fixture-model'}}){
  project=fs.realpathSync(project);assignment=JSON.parse(JSON.stringify(assignment));
  const runDir=path.join(project,'.agent-team/runs',config.pack,assignment.run),stateFile=path.join(runDir,'run.json');
  const env={};for(const key of ['PATH','HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS']){
    if(typeof environment?.[key]!=='string'||!environment[key]||environment[key].includes('\0'))throw Error('missing trusted channel environment');env[key]=environment[key];
  }
  env.CLAUDE_PROJECT_DIR=project;env.LANG='C.UTF-8';
  let failed=false,closed=false,rootThread,dispatch,spawnCompletion,waitPre,waitPost;
  const hooks=new Map(),pending=new Map();let next=1,waitCount=0;
  const check=()=>{
    if(failed||closed)throw Error('live host channel requires recovery');
    const state=JSON.parse(fs.readFileSync(stateFile));
    if(fs.readFileSync(path.join(path.dirname(runDir),'ACTIVE'),'utf8').trim()!==assignment.run||state.id!==assignment.run||state.status!=='active'||state.solo||state.stages?.[assignment.stage]?.status!=='running'||state.stages[assignment.stage].spans.at(-1)?.id!==assignment.attempt)throw Error('stale live host assignment');
    checkControlledApproval(state,assignment,approvalFile);
  };
  check();
  const policy=event=>{
    check();
    const result=spawnSync(process.execPath,[path.join(root,'hooks/policy.mjs'),'--explicit-pass'],{input:JSON.stringify(event),env,encoding:'utf8',timeout:1500,maxBuffer:262144,killSignal:'SIGKILL'});
    let decision;try{decision=JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;}catch{}
    // Existing policy has silent success for AgentWait and unwatched Agent
    // Post events. File effects still require its explicit positive result.
    const silentLifecycle=(event.tool_name==='AgentWait'||event.hook_event_name==='PostToolUse'&&event.tool_name==='Agent')&&!result.stdout.trim();
    if(result.error||result.status!==0||decision!=='pass'&&!silentLifecycle)throw Error('host canonical policy did not explicitly acknowledge '+event.hook_event_name+' '+event.tool_name+': '+(result.error?.message||result.stderr||result.stdout).slice(-1024));
    check();recordCodexEvidence(project,config.pack,assignment.run,[event],event.hook_event_name==='PreToolUse'?'pre':'post',{stateRoot:env.AGENT_TEAM_STATE});
  };
  const canonical=(event,args,phase,tool='Write')=>{
    policy({hook_event_name:phase,cwd:project,session_id:event.session_id,agent_id:event.agent_id,agent_type:'smsai:'+assignment.role,tool_use_id:event.tool_use_id,tool_name:tool,tool_input:tool==='Bash'?{command:args.command.map(arg=>"'"+arg.replaceAll("'","'\"'\"'")+"'").join(' ')}:{file_path:path.join(project,args.path),...(tool==='Write'?{content:args.content}:{})}});return true;
  };
  const effects=createEffects({project,authority,assignment,stateFile,approvalFile,canonical,testRuntime:testRuntime??{execute:options=>runIsolatedTest({...options,signal})}});
  const block=error=>{if(!failed){failed=true;try{effects.block(error.message);}catch{}}};
  const key=e=>[e.session_id,e.agent_id||'',e.tool_use_id,e.hook_event_name].join(':');
  return {
    directory:effects.guard.directory,
    block,
    accept(frame){
      try{
        check();
        if(frame?.channel!=='smsai-live-v1'||frame.id!==next++||!['hook','effect'].includes(frame.kind))throw Error('invalid or replayed live host frame');
        const payload=frame.payload;
        if(frame.kind==='hook'){
          const event=payload?.event;
          if(!event||!['PreToolUse','PostToolUse'].includes(event.hook_event_name)||event.cwd!=='/tmp/native-project'||typeof event.session_id!=='string'||!event.session_id||hooks.has(key(event)))throw Error('invalid live native hook');
          rootThread??=event.session_id;if(event.session_id!==rootThread)throw Error('live native root changed');
          const pre=hooks.get(key({...event,hook_event_name:'PreToolUse'}));
          if(event.hook_event_name==='PostToolUse'&&(!pre||pre.turn_id!==event.turn_id||pre.tool_name!==event.tool_name||!isDeepStrictEqual(pre.tool_input,event.tool_input)))throw Error('unmatched live native Post');
          if(event.tool_name==='spawn_agent'){
            if(event.agent_id||event.tool_input?.agent_type!==assignment.role||dispatch)throw Error('invalid live dispatch');
            if(event.hook_event_name==='PostToolUse'){
              const result=typeof event.tool_response==='string'?JSON.parse(event.tool_response):event.tool_response;
              if(typeof result?.agent_id!=='string'||!result.agent_id)throw Error('missing live child');dispatch={...event,child:result.agent_id};
            }
          }else if(['wait_agent','multi_agent_v1wait_agent'].includes(event.tool_name)){
            if(event.agent_id||!dispatch||!isDeepStrictEqual(event.tool_input?.targets,[dispatch.child])||(event.hook_event_name==='PostToolUse'&&pending.size))throw Error('invalid live wait');
            if(event.hook_event_name==='PreToolUse'){if(waitPre&&(!controlled||!waitPost))throw Error('duplicate live wait');if(++waitCount>(controlled?32:1))throw Error('live wait limit');waitPre=event;waitPost=undefined;}else{if(waitPost)throw Error('duplicate live wait');waitPost=event;}
          }else if(event.tool_name.includes('controlled')){
            if(event.agent_id!==dispatch?.child||event.agent_type!==assignment.role)throw Error('invalid live child effect');
            if(event.hook_event_name==='PostToolUse'){
              const operation=pending.get(event.tool_use_id);if(!operation)throw Error('unclaimed live Post');
              if(operation==='read')effects.acknowledgeRead(event);else if(operation==='test')effects.acknowledgeTest(event);else effects.acknowledge(event);
              pending.delete(event.tool_use_id);
            }
          }else throw Error('unsupported live hook');
          if(!event.tool_name.includes('controlled'))for(const normalized of normalizeEvents({...event,cwd:project}))policy(withTier(normalized,'codex',{models:{codex:models}}));
          hooks.set(key(event),structuredClone(event));return {};
        }
        if(pending.size||!payload?.request||payload.rootThread!==rootThread||!isDeepStrictEqual(payload.dispatch,dispatch))throw Error('unbound or concurrent live request');
        const request=payload.request,meta=request._meta,event=hooks.get([meta?.sessionId,meta?.threadId,meta?.callId,'PreToolUse'].join(':'));
        const binding={assignment,rootThread,dispatch,spawnCompletion:payload.spawnCompletion,event,request};
        const reading=request.name==='controlled_read',testing=request.name==='controlled_test';if(testing&&!controlled)throw Error('test runtime requires controlled mode');(testing?codexTestBinding:reading?codexReadBinding:codexEffectBinding)(binding);
        if(spawnCompletion&&!isDeepStrictEqual(spawnCompletion,payload.spawnCompletion))throw Error('live spawn changed');spawnCompletion=structuredClone(payload.spawnCompletion);
        effects.bind({session:rootThread,agent:dispatch.child});
        if(testing){pending.set(meta.callId,'test');return effects.test(request.arguments,event).then(content=>{check();return {content};}).catch(error=>{block(error);throw error;});}
        const content=reading?effects.read(request.arguments,event):effects.apply(request.arguments,event);
        pending.set(meta.callId,reading?'read':'write');return reading?{content}:{};
      }catch(error){block(error);throw error;}
    },
    async finish(native,checkpoint=()=>{}){
      try{
        check();if(pending.size||!isDeepStrictEqual(native.rootThread,rootThread)||!isDeepStrictEqual(native.dispatch,dispatch)||!isDeepStrictEqual(native.spawnCompletion,spawnCompletion)||!isDeepStrictEqual(native.waitPre,waitPre)||!isDeepStrictEqual(native.waitPost,waitPost))throw Error('live completion binding mismatch');
        const seal=await completeControlledStage({project,approvalFile,completion:{...native,assignment,effects},environment:env,checkpoint});closed=true;
        return {seal,receipt:fs.readFileSync(path.join(runDir,'receipts',assignment.stage+'.json'),'utf8')};
      }catch(error){block(error);throw error;}
    },
  };
}
