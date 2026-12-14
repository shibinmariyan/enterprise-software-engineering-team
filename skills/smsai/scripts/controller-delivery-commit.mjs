// Trusted-parent integration. Environment bindings restrict an already trusted
// caller; OS ownership/isolation must protect them from specialist processes.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {verifyControlledDelivery} from './controller-delivery.mjs';
import {lifecyclePending} from './lifecycle-transaction.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const config=JSON.parse(fs.readFileSync(path.join(here,'run-config.json')));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

// Called only while the runner owns its project lock, before current() performs
// integrity bookkeeping. No evidence is adopted or Git state changed here.
export function prepareControlledDelivery({project,command,restriction}){
  if(!['commit','accept'].includes(command)){
    if(restriction!==undefined)throw Error('controlled delivery supports only commit and accept');
    return null;
  }
  project=fs.realpathSync(project);
  const runs=path.join(project,'.agent-team','runs',config.pack);
  let id,state;
  try{
    id=fs.readFileSync(path.join(runs,'ACTIVE'),'utf8').trim();
    if(!/^[A-Za-z0-9-]+$/.test(id))throw Error('invalid controlled delivery run');
    state=JSON.parse(fs.readFileSync(path.join(runs,id,'run.json')));
  }catch(error){if(error.code==='ENOENT'&&restriction===undefined)return null;throw error;}
  if(restriction===undefined){
    if(state.controlledDelivery)throw Error('controlled delivery binding required');
    return null;
  }
  const request=JSON.parse(restriction),options=request?.options;
  if(request?.version!==1||!digest(request.stateSha256)||!digest(request.evidenceSha256)
    ||options?.project!==project||options.run!==id)throw Error('invalid controlled delivery restriction');
  const evidence=verifyControlledDelivery(options);
  if(evidence.stateSha256!==request.stateSha256||evidence.evidenceSha256!==request.evidenceSha256)throw Error('controlled delivery snapshot changed');
  const binding=run=>{
    if(run.id!==id)throw Error('controlled delivery run changed');
    for(const record of [run.state.commitIntent,run.state.commit])if(record&&record.controllerDeliverySha256!==evidence.evidenceSha256)throw Error('unbound or stale controlled delivery commit');
    if(command==='accept'&&!run.state.commit)throw Error('controlled delivery commit required before accept');
  };
  binding({id,state});
  return {evidenceSha256:evidence.evidenceSha256,revisions:structuredClone(evidence.revisions),check(run){
    binding(run);
    if(verifyControlledDelivery(options).evidenceSha256!==evidence.evidenceSha256)throw Error('controlled delivery evidence changed');
  }};
}

async function invoke(project,operation,env,timeoutMs,maxOutputBytes){
  return await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join(here,'run.mjs'),operation],{cwd:project,env,detached:true,stdio:['ignore','pipe','pipe']});
    let failure,bytes=0,settled=false,exitTimer;
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')failure??=error;}};
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(exitTimer);error?reject(error):resolve();};
    const stop=error=>{failure??=error;kill();exitTimer??=setTimeout(()=>finish(Error('delivery runner termination unresolved')),1000);};
    const timer=setTimeout(()=>stop(Error('delivery runner timed out')),timeoutMs);
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{bytes+=chunk.length;if(bytes>maxOutputBytes)stop(Error('delivery runner output limit'));});
    child.on('error',error=>stop(error));
    child.on('close',(code,signal)=>{
      kill();
      if(child.pid)try{process.kill(-child.pid,0);failure??=Error('delivery runner process group cleanup unresolved');}catch(error){if(error.code!=='ESRCH')failure??=error;}
      finish(failure??(code!==0||signal!==null?Error('controlled delivery runner failed; inspect retained run and commit intent'):undefined));
    });
  });
}

export async function commitControlledDelivery({environment,operation='commit',timeoutMs=30000,maxOutputBytes=262144,...options}){
  if(!['commit','accept'].includes(operation)||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000
    ||!Number.isInteger(maxOutputBytes)||maxOutputBytes<1||maxOutputBytes>1048576)throw Error('invalid controlled delivery operation or limits');
  options=structuredClone(options);options.project=fs.realpathSync(options.project);
  const env={};
  for(const key of ['PATH','HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS']){
    if(typeof environment?.[key]!=='string'||!environment[key]||environment[key].includes('\0'))throw Error('missing trusted delivery environment');
    env[key]=environment[key];
  }
  if(!['HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS'].every(key=>path.isAbsolute(env[key])))throw Error('unsafe delivery environment');
  const evidence=verifyControlledDelivery(options);
  env.CLAUDE_PROJECT_DIR=options.project;env.LANG='C.UTF-8';
  env.SMSAI_CONTROLLER_DELIVERY=JSON.stringify({version:1,options,stateSha256:evidence.stateSha256,evidenceSha256:evidence.evidenceSha256});
  await invoke(options.project,operation,env,timeoutMs,maxOutputBytes);
  if(lifecyclePending(path.join(options.project,'.agent-team','runs',config.pack)))throw Error('controlled delivery lifecycle acknowledgment pending; inspect retained journal');
  const bytes=fs.readFileSync(path.join(options.project,'.agent-team','runs',config.pack,options.run,'run.json'));
  const state=JSON.parse(bytes);
  if(state.id!==options.run||state.commit?.controllerDeliverySha256!==evidence.evidenceSha256||!state.controlledDelivery
    ||state.status!==(operation==='accept'?'accepted':'active'))throw Error('controlled delivery result mismatch');
  if(operation==='commit'&&verifyControlledDelivery(options).evidenceSha256!==evidence.evidenceSha256)throw Error('controlled delivery changed after commit');
  return {version:1,operation,run:options.run,evidenceSha256:evidence.evidenceSha256,stateSha256:hash(bytes),commit:structuredClone(state.commit)};
}
