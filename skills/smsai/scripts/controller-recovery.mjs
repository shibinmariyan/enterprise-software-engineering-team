// Explicit trusted-parent resource reconciliation only. The caller must first
// obtain the launcher's durable stopped-command proof; this API does not accept exports, replay work, settle
// stages or authorize delivery. Retained contexts are deliberately never deleted.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync,fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {SYNTHETIC_NATIVE_IMAGE,launchControlledStage} from './controller-launcher.mjs';
import {assignmentFiles} from './controller-scope.mjs';

const docker='/usr/local/bin/docker',socket=path.join(os.homedir(),'.docker/desktop/docker.sock');
const hash=value=>createHash('sha256').update(value).digest('hex');
const idPattern=/^[a-f0-9]{64}$/,imagePattern=/^sha256:[a-f0-9]{64}$/;
const supervisorFile=fileURLToPath(import.meta.url),shutdownMs=120000;
const supervisorError=()=>Error('controlled launch failed; retained ownership evidence may require reconciliation');

// Fixed transient helper: no work before the ready/start handshake. The helper
// owns the entire launch, so parent death cannot orphan an unsupervised client.
export function startSupervisedControlledLaunch(options){
  return new Promise((resolve,reject)=>{
    const {signal,...configuration}=options??{};
    if(signal?.aborted){reject(supervisorError());return;}
    let child,result,failed=false,started=false,closed=false,shutdownTimer;
    const abort=()=>{failed=true;if(child?.connected)child.send({type:'abort'},()=>{});armShutdown();};
    const armShutdown=()=>{if(!shutdownTimer)shutdownTimer=setTimeout(()=>{failed=true;child.kill('SIGKILL');},shutdownMs);};
    try{child=fork(supervisorFile,['--smsai-launch-supervisor'],{detached:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[],env:{HOME:os.homedir(),PATH:path.dirname(process.execPath)+':/usr/bin:/bin'}});}catch{reject(supervisorError());return;}
    const readyTimer=setTimeout(()=>{failed=true;if(child.connected)child.disconnect();armShutdown();},10000);
    // A live parent also has a finite bound if the helper itself becomes stuck.
    const lifetimeTimer=setTimeout(abort,180000);
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    child.on('message',message=>{
      if(message?.type==='ready'&&!started){clearTimeout(readyTimer);started=true;if(failed){abort();return;}try{child.send({type:'start',configuration},error=>{if(error)abort();});}catch{abort();}}
      else if(message?.type==='result'&&started&&!result){result=message.value;}
      else if(message?.type==='failed'){failed=true;armShutdown();}
      else{abort();}
    });
    child.on('error',()=>{failed=true;armShutdown();});
    child.on('close',(code,terminationSignal)=>{
      if(closed)return;closed=true;clearTimeout(readyTimer);clearTimeout(lifetimeTimer);clearTimeout(shutdownTimer);signal?.removeEventListener('abort',abort);
      if(!failed&&code===0&&!terminationSignal&&result!==undefined)resolve(result);else reject(supervisorError());
    });
  });
}
export const launchSupervisedControlledStage=startSupervisedControlledLaunch;

async function supervise(){
  if(!process.send)return;
  const controller=new AbortController();let started=false;
  const abort=()=>controller.abort();
  process.on('disconnect',()=>{abort();if(!started)clearTimeout(gate);});process.on('SIGTERM',abort);process.on('SIGINT',abort);
  const gate=setTimeout(()=>{controller.abort();if(process.connected)process.disconnect();},10000);
  process.on('message',async message=>{
    if(message?.type==='abort'){abort();if(!started){clearTimeout(gate);if(process.connected)process.disconnect();}return;}
    if(message?.type!=='start'||started){abort();return;}
    started=true;clearTimeout(gate);
    try{
      // Give a queued disconnect/abort a chance to run before creating effects.
      await new Promise(resolve=>setImmediate(resolve));
      if(controller.signal.aborted)throw supervisorError();
      const value=await launchControlledStage({...message.configuration,signal:controller.signal});
      await new Promise(resolve=>setImmediate(resolve));
      if(controller.signal.aborted)throw supervisorError();
      if(process.connected)await new Promise(resolve=>process.send({type:'result',value},()=>resolve()));
    }catch{process.exitCode=1;if(process.connected)await new Promise(resolve=>process.send({type:'failed'},()=>resolve()));}
    finally{if(process.connected)process.disconnect();}
  });
  process.send({type:'ready'});
}
if(process.argv[1]===supervisorFile&&process.argv[2]==='--smsai-launch-supervisor')await supervise();
function privateDirectory(value){
  if(typeof value!=='string'||!path.isAbsolute(value)||fs.realpathSync(value)!==value)throw Error('unsafe recovery directory');
  const stat=fs.lstatSync(value);
  if(!stat.isDirectory()||stat.uid!==process.geteuid()||(stat.mode&0o077))throw Error('recovery directory must be controller-owned and private');
}
function read(file,maxBytes=2097152){
  if(fs.realpathSync(file)!==file)throw Error('symbolic recovery input');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.geteuid()||s.nlink!==1||s.size>maxBytes)throw Error('unsafe recovery input');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}
}
function optional(file){return fs.lstatSync(file,{throwIfNoEntry:false})?read(file):null;}
function durable(file,value){
  const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const dir=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
function execute(args,{timeoutMs,maxOutputBytes}){
  const result=spawnSync(docker,args,{env:{PATH:process.env.PATH,HOME:os.homedir(),DOCKER_HOST:'unix://'+socket},encoding:'utf8',timeout:timeoutMs,maxBuffer:maxOutputBytes});
  if(result.error||result.status!==0)throw Error('recovery Docker command failed');
  return result.stdout;
}

// runtime.execute is dependency injection for trusted offline tests, never model
// or project configuration. It must return stdout or throw on any command error.
export async function reconcileControlledLaunch({authority,contextDirectory},runtime={}){
  privateDirectory(authority);privateDirectory(contextDirectory);
  const intentBytes=read(path.join(authority,'launch.intent.json')),intent=JSON.parse(intentBytes);
  if(intent.version!==1||!['foreground-synthetic-export','foreground-synthetic-host','foreground-controlled'].includes(intent.scope)||intent.image!==SYNTHETIC_NATIVE_IMAGE
    ||typeof intent.launchId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(intent.launchId)
    ||!['snapshotSha256',...(intent.scope==='foreground-controlled'?['taskSha256','catalogSha256']:['transportSha256'])].every(key=>/^[a-f0-9]{64}$/.test(intent[key])))throw Error('invalid launch intent');
  assignmentFiles(intent.assignment);
  if(!['run','stage','attempt','role'].every(key=>typeof intent.assignment[key]==='string'&&intent.assignment[key].length>0))throw Error('invalid launch assignment');
  const prefix='/tmp/smsai-launch-'+intent.launchId+'-';
  if(!contextDirectory.startsWith(prefix)||!/^[A-Za-z0-9]{6}$/.test(contextDirectory.slice(prefix.length)))throw Error('launch context identity mismatch');
  // The launcher permits 32 MiB of snapshot bytes, encoded as base64 plus metadata.
  const spec=JSON.parse(read(path.join(contextDirectory,'input/spec.json'),67108864));
  if(spec.mode!==intent.scope||spec.authority!==authority||!isDeepStrictEqual(spec.assignment,intent.assignment)
    ||hash(JSON.stringify(spec.snapshot))!==intent.snapshotSha256)throw Error('launch context provenance mismatch');
  if(intent.scope==='foreground-controlled'){
    if(!isDeepStrictEqual(spec.snapshot,[])||Object.hasOwn(intent,'transportSha256')
      ||fs.lstatSync(path.join(contextDirectory,'input/transport.mjs'),{throwIfNoEntry:false})
      ||!intent.models||Object.keys(intent.models).sort().join(',')!=='opus,sonnet'
      ||!Object.values(intent.models).every(model=>typeof model==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(model)&&model!=='inherit')
      ||!isDeepStrictEqual(spec.models,intent.models)||typeof spec.task!=='string'||!spec.task.trim()||Buffer.byteLength(spec.task)>32768
      ||typeof spec.catalog!=='string'||hash(spec.task)!==intent.taskSha256||hash(spec.catalog)!==intent.catalogSha256)throw Error('protected launch context provenance mismatch');
  }else if(hash(read(path.join(contextDirectory,'input/transport.mjs')))!==intent.transportSha256)throw Error('launch context provenance mismatch');
  const dockerfile=read(path.join(contextDirectory,'Dockerfile')).toString();
  if(!dockerfile.startsWith('FROM '+intent.image+'\nLABEL org.smsai.launch="'+intent.launchId+'"\n'))throw Error('launch build ownership mismatch');
  const contextSha256=hash(JSON.stringify({contextDirectory,spec,dockerfile}));
  const lock=path.join(authority,'launch.recovery.lock');fs.mkdirSync(lock,{mode:0o700});
  const outcome={version:1,launchId:intent.launchId,intentSha256:hash(intentBytes),contextDirectory,contextSha256,
    cleanupVerified:false,reason:'daemon-settlement-unconfirmed',removedContainers:[],removedImages:[],contextRetained:true};
  try{
    // Parent death is insufficient: detached Docker clients may outlive it.
    // Only the launcher's durable promise that all owned command groups stopped
    // permits daemon inspection/cleanup. This is never daemon-settlement proof.
    const owner=intent.owner;
    const validOwner=owner&&Object.keys(owner).sort().join(',')==='bootId,pid,startTime,version'
      &&owner.version===1&&Number.isInteger(owner.pid)&&owner.pid>1&&owner.pid<=2147483647
      &&typeof owner.startTime==='string'&&/^[1-9][0-9]{0,19}$/.test(owner.startTime)
      &&typeof owner.bootId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner.bootId);
    const completedBytes=optional(path.join(authority,'launch.owner-complete.json'));
    let completed;
    try{completed=completedBytes&&JSON.parse(completedBytes);}catch{}
    if(!validOwner||!isDeepStrictEqual(completed,{version:1,launchId:intent.launchId,owner,commandsStopped:true})){
      outcome.reason='launcher-client-stop-unconfirmed';return outcome;
    }
    outcome.launcherCommandsStopped=true;
    const deadline=performance.now()+30000;let commands=0;
    const run=async args=>{
      if(++commands>64||performance.now()>=deadline)throw Error('recovery command budget exceeded');
      const timeoutMs=Math.max(1,Math.floor(Math.min(10000,deadline-performance.now())));let timer;
      try{
        const output=await Promise.race([Promise.resolve().then(()=>(runtime.execute??execute)(args,{timeoutMs,maxOutputBytes:262144})),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('recovery command timeout')),timeoutMs);})]);
        if(typeof output!=='string'||Buffer.byteLength(output)>262144)throw Error('invalid recovery Docker response');return output.trim();
      }finally{clearTimeout(timer);}
    };
    const name='smsai-synthetic-'+intent.launchId;
    const cidBytes=optional(path.join(contextDirectory,'container.id'));
    let cid=cidBytes?.toString().trim();if(cid&&!idPattern.test(cid))throw Error('invalid recorded container identity');
    if(cidBytes&&!cid)throw Error('invalid recorded container identity');
    const imageBytes=optional(path.join(contextDirectory,'image.id'));
    let image=imageBytes?.toString().trim();if(imageBytes&&!imagePattern.test(image))throw Error('invalid recorded image identity');
    const createdFile=path.join(authority,'launch.recovery.created.json'),createdBytes=optional(createdFile);
    if(createdBytes){const created=JSON.parse(createdBytes);
      if(created.version!==1||created.launchId!==intent.launchId||created.contextSha256!==contextSha256||!idPattern.test(created.id)||!imagePattern.test(created.image)
        ||(cid&&created.id!==cid)||(image&&created.image!==image))throw Error('recovery creation record mismatch');
      cid=created.id;image=created.image;
    }
    const named=await run(['container','ls','-a','--no-trunc','--filter','name=^/'+name+'$','--format','{{.ID}}']);
    if(named){
      if(!idPattern.test(named)||(cid&&named!==cid))throw Error('container identity mismatch');
      const fields=(await run(['container','inspect','--format','{{.Id}}\n{{.Name}}\n{{.Image}}',named])).split('\n');
      if(fields.length!==3||fields[0]!==named||fields[1]!=='/'+name||!imagePattern.test(fields[2])||(image&&image!==fields[2]))throw Error('container ownership mismatch');
      image=fields[2];
      if(await run(['image','inspect','--format','{{ index .Config.Labels "org.smsai.launch" }}',image])!==intent.launchId)throw Error('image ownership mismatch');
      cid=named;
      // Durable creation acknowledgment precedes removal. A crash between these
      // operations can be retried without mistaking subsequent absence for proof.
      if(!createdBytes)durable(createdFile,{version:1,launchId:intent.launchId,contextSha256,id:cid,image});
      await run(['rm','-f',cid]);outcome.removedContainers.push(cid);
    }
    if(await run(['container','ls','-a','--no-trunc','--filter','name=^/'+name+'$','--format','{{.ID}}']))throw Error('owned container remains');
    if(cid&&await run(['container','ls','-a','--no-trunc','--filter','id='+cid,'--format','{{.ID}}']))throw Error('recorded container absence unverified');
    const images=(await run(['image','ls','-a','--no-trunc','-q','--filter','label=org.smsai.launch='+intent.launchId])).split('\n').filter(Boolean);
    if(images.length>16)throw Error('recovery image bound exceeded');
    const parents=new Map();
    for(const owned of new Set(images)){
      if(!imagePattern.test(owned)||await run(['image','inspect','--format','{{ index .Config.Labels "org.smsai.launch" }}',owned])!==intent.launchId)throw Error('image ownership mismatch');
      const parent=await run(['image','inspect','--format','{{.Parent}}',owned]);
      if(parent&&!imagePattern.test(parent))throw Error('invalid owned image parent');parents.set(owned,parent);
    }
    // Classic offline builds leave labeled intermediate images too. Remove
    // verified children before parents, independent of Docker listing order.
    while(parents.size){
      const leaf=[...parents.keys()].find(owned=>![...parents.values()].includes(owned));
      if(!leaf)throw Error('owned image ancestry unresolved');
      await run(['image','rm','--no-prune',leaf]);outcome.removedImages.push(leaf);parents.delete(leaf);
    }
    if(await run(['image','ls','-a','--no-trunc','-q','--filter','label=org.smsai.launch='+intent.launchId]))throw Error('owned image remains');
    // No CID and no observed owned create can mean a still-pending build/create.
    // Repeated empty queries, an image ID, and elapsed time cannot prove otherwise.
    if(cid){outcome.cleanupVerified=true;outcome.reason='owned-resources-reconciled';outcome.containerId=cid;}
  }catch(error){outcome.cleanupVerified=false;outcome.reason='reconciliation-failed';outcome.error=error.message;}
  finally{
    try{durable(path.join(authority,'launch.recovery.'+randomUUID()+'.json'),outcome);}finally{fs.rmdirSync(lock);}
  }
  return outcome;
}
