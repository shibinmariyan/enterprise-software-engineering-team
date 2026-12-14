// Dormant trusted-controller primitive, not a launcher or an authority boundary.
// All arguments (including native ingestion, effects and environment) must come
// from the protected parent. Child-supplied JSON cannot establish provenance.
// Preserves the runner nativeHost pin; does not activate its separate evidence
// gate or establish OS isolation. A seal is not delivery/commit permission.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {spawn} from 'node:child_process';
import {checkControlledApproval,isBootstrapAssignment} from './controller-bootstrap.mjs';
import {codexStageCompletion} from './controller-codex.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const config=JSON.parse(fs.readFileSync(path.join(here,'run-config.json')));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const syncDirectory=directory=>{const fd=fs.openSync(directory,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
function read(file){
  if(fs.realpathSync(path.dirname(file))!==path.dirname(file))throw Error('unsafe completion parent');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1)throw Error('unsafe completion file');return {bytes:fs.readFileSync(fd),mode:stat.mode&0o777};}finally{fs.closeSync(fd);}
}
const json=file=>JSON.parse(read(file).bytes);
function writeOnce(file,value){
  const temporary=path.join(path.dirname(file),'.stage-'+randomUUID()+'.tmp');
  const fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.linkSync(temporary,file);}finally{fs.unlinkSync(temporary);}
  syncDirectory(path.dirname(file));
}

// Fixed executable/operation: no shell, alternative runner or arbitrary command.
// A runner may mutate state before failing; every failure retains the reservation.
async function endStage(project,stage,env,timeoutMs,maxOutputBytes){
  return await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join(here,'run.mjs'),'end',stage],{cwd:project,env,detached:true,stdio:['ignore','pipe','pipe']});
    let failure,bytes=0,settled=false,exitTimer;
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')failure??=error;}};
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(exitTimer);error?reject(error):resolve();};
    const stop=error=>{failure??=error;kill();exitTimer??=setTimeout(()=>finish(Error('runner termination unresolved')),1000);};
    const timer=setTimeout(()=>stop(Error('runner completion timed out')),timeoutMs);
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{bytes+=chunk.length;if(bytes>maxOutputBytes)stop(Error('runner completion output limit'));});
    child.on('error',error=>stop(error));
    child.on('close',(code,signal)=>{
      kill();
      if(child.pid)try{process.kill(-child.pid,0);failure??=Error('runner process group cleanup unresolved');}catch(error){if(error.code!=='ESRCH')failure??=error;}
      finish(failure??(code!==0||signal!==null?Error('runner end failed'):undefined));
    });
  });
}

export async function completeControlledStage({project,approvalFile,completion,environment,
  timeoutMs=30000,maxOutputBytes=262144,checkpoint=()=>{}}){
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000||!Number.isInteger(maxOutputBytes)||maxOutputBytes<1||maxOutputBytes>1048576)throw Error('invalid runner limits');
  project=fs.realpathSync(project);
  const assignment=structuredClone(completion?.assignment);
  const stage=config.stages.find(row=>row.id===assignment?.stage&&row.role===assignment.role);
  if(!stage?.writes||!config.roleHandoffs||!/^[A-Za-z0-9-]+$/.test(assignment?.run??''))throw Error('unsupported controlled stage');
  const runDirectory=path.join(project,'.agent-team','runs',config.pack,assignment.run);
  const stateFile=path.join(runDirectory,'run.json');
  if(assignment.inboxPath!==path.relative(project,path.join(runDirectory,'inbox',stage.id+'.json')).split(path.sep).join('/'))throw Error('completion inbox mismatch');
  const directory=completion.effects?.guard?.directory;
  if(typeof directory!=='string'||!path.isAbsolute(directory)||fs.realpathSync(directory)!==directory)throw Error('unsafe completion authority');
  for(const dir of [directory,path.dirname(directory)]){const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.uid!==process.geteuid()||(stat.mode&0o077))throw Error('completion authority must be private and controller-owned');}
  if(!isDeepStrictEqual(json(path.join(directory,'assignment.json')),{version:1,assignment:JSON.parse(JSON.stringify(assignment))}))throw Error('protected assignment mismatch');
  // The trusted caller supplies only this small environment surface. Never pass
  // through NODE_OPTIONS, loader overrides, Git overrides or caller runner paths.
  const env={};
  for(const key of ['PATH','HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS']){
    if(typeof environment?.[key]!=='string'||!environment[key]||environment[key].includes('\0'))throw Error('missing trusted runner environment');
    env[key]=environment[key];
  }
  env.CLAUDE_PROJECT_DIR=project;env.LANG='C.UTF-8';
  if(!path.isAbsolute(env.HOME)||!path.isAbsolute(env.AGENT_TEAM_STATE)||!path.isAbsolute(env.AGENT_TEAM_RECORDS))throw Error('unsafe runner environment');
  const checkState=status=>{
    const active=read(path.join(path.dirname(runDirectory),'ACTIVE')).bytes.toString().trim();
    const state=json(stateFile),current=state.stages?.[stage.id];
    if(active!==assignment.run||state.id!==assignment.run||state.status!=='active'||state.solo||current?.status!==status||current.spans?.at(-1)?.id!==assignment.attempt)throw Error('stale completion attempt');
    try{checkControlledApproval(state,assignment,approvalFile);}catch(error){throw Error('completion approval changed: '+error.message);}
    return state;
  };
  const bootstrap=isBootstrapAssignment(assignment);
  const nativeHost=structuredClone(checkState('running').nativeHost);
  const identity=codexStageCompletion({...completion,assignment});
  const effects=completion.effects.effects,reads=completion.effects.reads??[],tests=completion.effects.tests??[];
  const manifest=new Map();
  const add=(relative,sha256)=>{
    if(typeof relative!=='string'||!relative||path.posix.normalize(relative)!==relative||relative.includes('\\')||path.isAbsolute(relative)||relative.split('/').some(part=>['..','.','.git'].includes(part))||!(/^[a-f0-9]{64}$/).test(sha256))throw Error('invalid completed revision');
    manifest.set(relative,sha256);
  };
  for(const effect of effects)add(effect.path,effect.afterSha256);
  for(const row of reads)if(!manifest.has(row.path))add(row.path,row.sha256);
  for(const row of tests)for(const item of row.manifest)if(!manifest.has(item.path))add(item.path,item.sha256);
  const revisions=()=>[...manifest].map(([relative,sha256])=>{
    const file=read(path.join(project,relative));if(hash(file.bytes)!==sha256)throw Error('completed revision changed');
    return {path:relative,sha256,mode:file.mode};
  });
  const frozen=revisions(),handoffSha256=manifest.get(assignment.inboxPath);
  const intent={version:1,assignmentSha256:hash(JSON.stringify(assignment)),run:assignment.run,stage:stage.id,attempt:assignment.attempt,role:assignment.role,identity,approvalSha256:bootstrap?null:assignment.approvalSha256,...(bootstrap?{bootstrap:true}:{}),revisions:frozen};
  // Existing or partially written reservation always refuses retry, including
  // when runner end already committed but no seal could be published.
  writeOnce(path.join(directory,'stage-completion.intent.json'),intent);
  checkpoint('reserved');
  checkState('running');
  codexStageCompletion({...completion,assignment});
  if(!isDeepStrictEqual(revisions(),frozen))throw Error('completed revision changed');
  env.SMSAI_CONTROLLER_END=JSON.stringify({run:assignment.run,stage:stage.id,attempt:assignment.attempt,stateSha256:hash(read(stateFile).bytes)});
  await endStage(project,stage.id,env,timeoutMs,maxOutputBytes);
  checkpoint('runner-ended');
  const state=checkState('done'),receiptFile=path.join(runDirectory,'receipts',stage.id+'.json');
  const receiptBytes=read(receiptFile).bytes,receipt=JSON.parse(receiptBytes);
  if(!isDeepStrictEqual(state.nativeHost,nativeHost)||receipt.stage!==stage.id||receipt.role!==assignment.role||receipt.attemptId!==assignment.attempt||receipt.handoff!==handoffSha256
    ||state.stages[stage.id].spans.at(-1).outcome!=='completed'
    ||stage.verdict&&(receipt.verdict!=='pass'||state.stages[stage.id].verdict!=='pass')
    ||hash(read(path.join(runDirectory,'handoffs',stage.writes+'.json')).bytes)!==handoffSha256
    ||!Array.isArray(receipt.changed)||!receipt.reviewedFiles)throw Error('runner receipt mismatch');
  if(!isDeepStrictEqual(revisions(),frozen))throw Error('completed revision changed');
  for(const file of frozen.filter(file=>file.path!==assignment.inboxPath))if(receipt.reviewedFiles[file.path]!==file.mode.toString(8)+':'+file.sha256)throw Error('runner reviewed revision mismatch');
  const allowed=new Set(effects.filter(effect=>effect.path!==assignment.inboxPath).map(effect=>effect.path));
  if(receipt.changed.some(file=>!allowed.has(file)))throw Error('runner changed scope mismatch');
  const seal={...intent,project,receiptSha256:hash(receiptBytes),stateSha256:hash(read(stateFile).bytes),handoffSha256};
  checkpoint('verified');
  if(!isDeepStrictEqual(checkState('done').nativeHost,nativeHost))throw Error('native host changed');
  if(hash(read(receiptFile).bytes)!==seal.receiptSha256||hash(read(stateFile).bytes)!==seal.stateSha256||hash(read(path.join(runDirectory,'handoffs',stage.writes+'.json')).bytes)!==handoffSha256||!isDeepStrictEqual(revisions(),frozen))throw Error('completion changed before seal');
  writeOnce(path.join(directory,'stage-completion.seal.json'),seal);
  return seal;
}
