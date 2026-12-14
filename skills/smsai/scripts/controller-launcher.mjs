// Trusted terminal launcher. Protected stages use parent-owned provider routing;
// synthetic export/live modes remain explicit. No copyback, commit or delivery permission. Configuration
// must originate in the protected parent, never in model/project tool arguments.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {StringDecoder} from 'node:string_decoder';
import {spawn,spawnSync} from 'node:child_process';
import {checkControlledApproval} from './controller-bootstrap.mjs';
import {createHostChannel} from './controller-channel.mjs';
import {createProviderBroker,readModelCatalog} from './controller-provider.mjs';
import {assignmentFiles} from './controller-scope.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
export const SYNTHETIC_NATIVE_IMAGE='sha256:15108a7e6f4d02255d73b3fc8bc598c258e8c7a8566af22d24570c13dba0003f';
const docker='/usr/local/bin/docker',socket=path.join(os.homedir(),'.docker/desktop/docker.sock');
const hash=value=>createHash('sha256').update(value).digest('hex');
const inside=(base,value)=>value.startsWith(base+path.sep);
const ownedDirectory=value=>{if(typeof value!=='string'||!path.isAbsolute(value)||fs.realpathSync(value)!==value)throw Error('unsafe project directory');const stat=fs.lstatSync(value);if(!stat.isDirectory()||stat.uid!==process.geteuid())throw Error('project must be controller-owned');return value;};
const privateDirectory=value=>{if(typeof value!=='string'||!path.isAbsolute(value)||fs.realpathSync(value)!==value)throw Error('unsafe launcher directory');const stat=fs.lstatSync(value);if(!stat.isDirectory()||stat.uid!==process.geteuid()||(stat.mode&0o077))throw Error('launcher directory must be controller-owned and private');return value;};
const read=file=>{if(fs.realpathSync(file)!==file)throw Error('symbolic launcher input');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>2097152)throw Error('unsafe or oversized launcher input');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}};
function durable(file,value){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const dir=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}}
function scan(directory,rows=[],limit={bytes:0,count:0}){
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
    const file=path.join(directory,entry.name),stat=fs.lstatSync(file);
    if(stat.isDirectory()){if(fs.realpathSync(file)!==file)throw Error('unsafe snapshot directory');if(++limit.count>4096)throw Error('snapshot bound exceeded');rows.push({path:file,type:'directory'});scan(file,rows,limit);}
    else{
      const content=read(file);limit.bytes+=content.length;limit.count++;
      if(limit.bytes>33554432||limit.count>4096)throw Error('snapshot bound exceeded');
      rows.push({path:file,content:content.toString('base64'),sha256:hash(content),mode:stat.mode&0o777});
    }
  }return rows;
}
const command=(args,options={})=>new Promise((resolve,reject)=>{
  const child=spawn(docker,args,{env:{PATH:process.env.PATH,HOME:os.homedir(),DOCKER_HOST:'unix://'+socket,DOCKER_BUILDKIT:'0'},detached:true,stdio:[options.channel?'pipe':'ignore','pipe','pipe']});
  let out='',err='',failure,bytes=0,settled=false,clientStopped=false,exitTimer,frames='';const decoder=new StringDecoder('utf8');let providerNext=0;
  const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(exitTimer);options.signal?.removeEventListener('abort',abort);options.onStopped?.(clientStopped);error?reject(error):resolve(out);};
  const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')failure??=error;}};
  const stop=reason=>{reason.operationUnconfirmed=true;failure??=reason;kill();exitTimer??=setTimeout(()=>{const error=Error('Docker client termination unresolved: '+failure.message);error.operationUnconfirmed=true;finish(error);},1000);};
  const timer=setTimeout(()=>stop(Error('Docker command timeout')),options.commandTimeout??90000);
  const abort=()=>stop(Error('launcher cancelled'));options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();
  child.stdin?.on('error',error=>stop(error));
  for(const [stream,which] of [[child.stdout,'out'],[child.stderr,'err']])stream.on('data',chunk=>{
    bytes+=chunk.length;if(bytes>12582912)return stop(Error('Docker output limit'));
    if(which==='err'){err+=chunk;return;}const text=decoder.write(chunk);if(!options.channel){out+=text;return;}
    frames+=text;if(Buffer.byteLength(frames)>8388608)return stop(Error('Docker frame limit'));
    while(frames.includes('\n')){const index=frames.indexOf('\n'),line=frames.slice(0,index);frames=frames.slice(index+1);try{const frame=JSON.parse(line);if(frame.channel==='smsai-live-v1'){if(Buffer.byteLength(line)>2097152)throw Error('live frame limit');Promise.resolve(options.channel.accept(frame)).then(result=>{if(!settled)child.stdin.write(JSON.stringify({id:frame.id,allow:true,result})+'\n');}).catch(stop);}else if(frame.channel==='smsai-provider-v1'){
      if(!options.provider||Buffer.byteLength(line)>2097152||frame.id!==++providerNext)throw Error('invalid provider frame');
      options.provider.request(frame.body).then(result=>{if(!settled&&!failure)child.stdin.write(JSON.stringify({channel:frame.channel,id:frame.id,allow:true,result})+'\n');},()=>{options.channel.block(Error('protected provider failed'));stop(Error('protected provider failed'));});
    }else out+=line+'\n';}catch(error){options.channel.block(error);stop(error);}}
  });
  child.on('error',error=>stop(error));child.on('close',(code,signal)=>{kill();if(child.pid)try{process.kill(-child.pid,0);failure??=Error('Docker client group cleanup unresolved');}catch(error){if(error.code==='ESRCH')clientStopped=true;else failure??=error;}else clientStopped=true;if(!failure&&(code!==0||signal))failure=Error('Docker command failed: '+err.slice(-4096));if(failure)failure.operationUnconfirmed=true;finish(failure);});
});
const dockerSync=(args,deadline=Infinity,onStopped=()=>{})=>{
  const remaining=deadline-Date.now();if(remaining<=0)throw Error('owned Docker cleanup deadline exceeded');
  const r=spawnSync(docker,args,{env:{PATH:process.env.PATH,HOME:os.homedir(),DOCKER_HOST:'unix://'+socket},detached:true,killSignal:'SIGKILL',encoding:'utf8',timeout:Math.min(10000,remaining),maxBuffer:262144});
  let stopped=!r.pid&&['ENOENT','EACCES','EPERM','EAGAIN','ENOMEM','ENOEXEC'].includes(r.error?.code);
  if(r.pid){try{process.kill(-r.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH'){onStopped(false);throw Error('Docker cleanup client termination unresolved');}}try{process.kill(-r.pid,0);}catch(error){stopped=error.code==='ESRCH';}}
  onStopped(stopped);if(!stopped)throw Error('Docker cleanup client group unresolved');
  if(r.error||r.status!==0)throw Error('owned Docker cleanup/check failed: '+(r.stderr||r.error?.message));return r.stdout.trim();
};

export async function launchControlledStage({mode,disposableRoot,project,authority,deliveryAuthority,assignment,approvalFile,environment,transportScript,transportSha256,provider,models,modelCatalogFile,task,timeoutMs,signal}){
  const controlled=mode==='foreground-controlled',live=controlled||mode==='foreground-synthetic-host';
  if(!live&&mode!=='foreground-synthetic-export')throw Error('only foreground synthetic export is supported; activation unavailable');
  timeoutMs??=controlled?900000:45000;
  if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>(controlled?3600000:60000)||signal?.aborted)throw Error('invalid lifecycle or cancelled launch');
  if(!controlled)disposableRoot=privateDirectory(disposableRoot);authority=privateDirectory(authority);
  if((!controlled&&(!disposableRoot.startsWith('/tmp/')||!inside(disposableRoot,project)||!inside(disposableRoot,authority)))||(authority===project||inside(project,authority)||inside(authority,project)))throw Error('synthetic project/authority boundary mismatch');
  (controlled?ownedDirectory:privateDirectory)(project);
  if(deliveryAuthority!==undefined){privateDirectory(deliveryAuthority);if(!live||!controlled&&!inside(disposableRoot,deliveryAuthority)||deliveryAuthority===project||inside(project,deliveryAuthority)||inside(deliveryAuthority,project))throw Error('delivery authority boundary mismatch');}
  if(Object.keys(environment??{}).some(key=>!['HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS'].includes(key)))throw Error('unsupported trusted environment');
  for(const key of ['HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS']){
    const value=environment?.[key];if(typeof value!=='string'||(!controlled&&!inside(disposableRoot,value))||value===project||inside(project,value)||inside(value,project)||value===authority||inside(authority,value)||inside(value,authority)||fs.realpathSync(path.dirname(value))!==path.dirname(value))throw Error('unsafe trusted environment boundary');
    if(fs.existsSync(value))privateDirectory(value);
  }
  assignment=JSON.parse(JSON.stringify(assignment));assignmentFiles(assignment);
  const config=JSON.parse(read(path.join(root,'skills/smsai/scripts/run-config.json')));
  if(!config.stages.some(row=>row.id===assignment.stage&&row.role===assignment.role&&row.writes)||!controlled&&assignment.testJobs?.length||!/^[A-Za-z0-9-]+$/.test(assignment.run))throw Error('unsupported assignment/runtime');
  const stateFile=path.join(project,'.agent-team/runs',config.pack,assignment.run,'run.json');
  const stateBytes=read(stateFile),state=JSON.parse(stateBytes);
  const activeFile=path.join(path.dirname(path.dirname(stateFile)),'ACTIVE');
  if(read(activeFile).toString().trim()!==assignment.run||state.id!==assignment.run||state.stages?.[assignment.stage]?.status!=='running'||state.stages[assignment.stage].spans.at(-1)?.id!==assignment.attempt||!isDeepStrictEqual(state.approvedFiles,assignment.approvedFiles))throw Error('stale launcher assignment');
  if(!inside(environment.AGENT_TEAM_STATE,approvalFile))throw Error('approval boundary/revision mismatch');
  checkControlledApproval(state,assignment,approvalFile);
  let transport,catalog,broker;
  if(controlled){
    if(transportScript!==undefined||transportSha256!==undefined||!models||Object.keys(models).sort().join(',')!=='opus,sonnet'||!Object.values(models).every(model=>typeof model==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(model)&&model!=='inherit')||typeof task!=='string'||!task.trim()||Buffer.byteLength(task)>32768)throw Error('protected stage requires fixed provider, models and bounded task');
    // Explicit manifests do not grant credential/private-runtime disclosure.
    const privatePath=relative=>typeof relative!=='string'||relative.split(/[\\/]/).some(part=>/^\.env(?:[.-]|$)/i.test(part)||['.git','.ssh','.aws','.codex','.agent-team','.smsai'].includes(part.toLowerCase())||/^(?:credentials?|secrets?|tokens?)(?:[.-]|$)/i.test(part)||/^id_(?:rsa|dsa|ecdsa|ed25519)(?:[.-]|$)/i.test(part)||/\.(?:pem|key|p12|pfx)$/i.test(part));
    if([...assignmentFiles(assignment),...(assignment.readFiles??[])].some(row=>privatePath(row.path)))throw Error('protected credential/private-runtime paths unsupported');
    for(const file of [provider?.credentialFile,modelCatalogFile])if(typeof file!=='string'||[project,root,...Object.values(environment)].some(dir=>file===dir||inside(dir,file)))throw Error('protected provider inputs must remain outside snapshots/runtime');
    catalog=readModelCatalog(modelCatalogFile,models);broker=createProviderBroker({provider,models,signal});
  }else{
    if(typeof transportScript!=='string'||!inside(disposableRoot,transportScript))throw Error('untrusted synthetic transport');
    transport=read(transportScript);if(hash(transport)!==transportSha256)throw Error('untrusted synthetic transport');
  }
  const snapshot=[],limits={bytes:0,count:0},seen=new Set();
  for(const dir of controlled?[]:[project,...Object.values(environment)])if(fs.existsSync(dir))for(const row of scan(dir,[],limits)){if(seen.has(row.path))throw Error('overlapping snapshot roots');seen.add(row.path);snapshot.push(row);}
  const checkAssigned=()=>{for(const row of assignmentFiles(assignment)){const file=path.join(project,row.path);if(row.expectedSha256==='absent'){if(fs.existsSync(file))throw Error('assigned host revision changed');}else if(hash(read(file))!==row.expectedSha256)throw Error('assigned host revision changed');}};
  checkAssigned();
  if(process.platform!=='linux'||Number(process.versions.node.split('.')[0])!==22)throw Error('unsupported launcher host (Linux Node22 required)');
  const identity={run:assignment.run,stage:assignment.stage,attempt:assignment.attempt};
  const launchId=randomUUID(),name='smsai-synthetic-'+launchId;
  const owner={version:1,pid:process.pid,startTime:fs.readFileSync('/proc/self/stat','utf8').split(') ').at(-1).split(' ')[19],bootId:fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()};
  durable(path.join(authority,'launch.intent.json'),{version:1,launchId,scope:mode,owner,assignment,image:SYNTHETIC_NATIVE_IMAGE,...(controlled?{provider:broker.publicSettings,models,taskSha256:hash(task),catalogSha256:hash(catalog)}:{transportSha256}),snapshotSha256:hash(JSON.stringify(snapshot))});
  const staging=fs.mkdtempSync(path.join('/tmp','smsai-launch-'+launchId+'-'));let image,cleanupError,result,failure,hostChannel,operation='preparation',clientsStopped=true;
  const markStopped=stopped=>{if(stopped!==true)clientsStopped=false;};
  const abort=()=>{broker?.close();hostChannel?.block(Error('launcher cancelled'));};signal?.addEventListener('abort',abort,{once:true});
  try{
    if(live)hostChannel=createHostChannel({project,authority:deliveryAuthority??authority,assignment,approvalFile,models,controlled,signal,environment:{...environment,PATH:path.dirname(process.execPath)+':/usr/bin:/bin'}});
    fs.mkdirSync(path.join(staging,'runtime'));for(const item of ['package.json','pack.spec.json','hooks','adapters','agents','skills']){
      const source=path.join(root,item);if(fs.lstatSync(source).isDirectory()){scan(source);fs.cpSync(source,path.join(staging,'runtime',item),{recursive:true,dereference:false});}else fs.copyFileSync(source,path.join(staging,'runtime',item));
    }
    fs.mkdirSync(path.join(staging,'input'),{mode:0o700});
    fs.writeFileSync(path.join(staging,'input/spec.json'),JSON.stringify({mode,project,authority,assignment,approvalFile,environment,timeoutMs,snapshot,...(controlled?{models,catalog,task}: {})}),{mode:0o600});
    if(!controlled)fs.writeFileSync(path.join(staging,'input/transport.mjs'),transport,{mode:0o644});
    fs.writeFileSync(path.join(staging,'hooks.json'),JSON.stringify({hooks:Object.fromEntries(['PreToolUse','PostToolUse'].map(event=>[event,[{matcher:'*',hooks:[{type:'command',command:'node /opt/smsai/skills/smsai/scripts/controller-native-hook.mjs'}]}]]))}));
    fs.writeFileSync(path.join(staging,'Dockerfile'),'FROM '+SYNTHETIC_NATIVE_IMAGE+'\nLABEL org.smsai.launch="'+launchId+'"\nCOPY runtime /opt/smsai\nCOPY input /opt/input\n'+(controlled?'':'COPY input/transport.mjs /opt/synthetic-transport.mjs\n')+'COPY hooks.json /etc/codex/hooks.json\n');
    operation='build';
    await command(['build','--force-rm','--pull=false','--network=none','--iidfile',path.join(staging,'image.id'),staging],{signal,onStopped:markStopped});
    image=read(path.join(staging,'image.id')).toString().trim();if(!/^sha256:[a-f0-9]{64}$/.test(image)||dockerSync(['image','inspect','--format','{{ index .Config.Labels "org.smsai.launch" }}',image],Infinity,markStopped)!==launchId)throw Error('owned image identity mismatch');
    if(signal?.aborted)throw Error('launcher cancelled after settled build');
    operation='run';
    const raw=await command(['run',...(live?['-i']:[]),'--cidfile',path.join(staging,'container.id'),'--name',name,'--rm','--pull=never','--network','none','--read-only','--user','0:0','--cap-drop','ALL','--cap-add','SETUID','--cap-add','SETGID','--security-opt','no-new-privileges','--pids-limit','128','--memory','2g','--cpus','2','--tmpfs','/tmp:rw,exec,nosuid,nodev,size=1024m','--entrypoint','node',image,'/opt/smsai/skills/smsai/scripts/controller-native-worker.mjs'],{signal,commandTimeout:timeoutMs+30000,channel:hostChannel,provider:broker,onStopped:markStopped});
    operation='retention';
    result=JSON.parse(raw);
    if(controlled){
      if(result.scope!=='protected-native-channel'||!isDeepStrictEqual(result.assignment,assignment)||!result.cleanup?.length||result.cleanup.some(row=>row.livePids.length))throw Error('protected native result mismatch');
    }else{
    if(result.scope!=='disposable-export-only'||!isDeepStrictEqual(result.assignment,assignment))throw Error('retained assignment mismatch');
    if(result.seal?.project!==project||result.seal.run!==identity.run||result.seal.stage!==identity.stage||result.seal.attempt!==identity.attempt||result.seal.receiptSha256!==hash(result.receipt)||result.seal.assignmentSha256!==hash(JSON.stringify(assignment))||!result.seal.identity?.session||!result.seal.identity?.agent)throw Error('retained seal mismatch');
    if(!result.cleanup?.length||result.cleanup.some(row=>row.livePids.length))throw Error('retained cleanup mismatch');
    if(!isDeepStrictEqual(JSON.parse(result.artifacts?.['assignment.json']??'null'),{version:1,assignment})||!isDeepStrictEqual(JSON.parse(result.artifacts?.['stage-completion.seal.json']??'null'),result.seal))throw Error('retained durable artifact mismatch');
    const intent=JSON.parse(result.artifacts?.['stage-completion.intent.json']??'null');
    if(!intent||Object.keys(intent).some(key=>!isDeepStrictEqual(intent[key],result.seal[key])))throw Error('retained intent mismatch');
    }
    if(hash(read(stateFile))!==hash(stateBytes)||read(activeFile).toString().trim()!==assignment.run)throw Error('host assignment changed during export');
    checkControlledApproval(JSON.parse(read(stateFile)),assignment,approvalFile);
    const native=result.native;
    if(!native?.rootThread||(!controlled&&(native.rootThread!==result.seal.identity.session||native.dispatch?.child!==result.seal.identity.agent))||native.dispatch?.tool_input?.agent_type!==assignment.role||native.spawnCompletion?.sender_thread_id!==native.rootThread||!isDeepStrictEqual(native.spawnCompletion?.receiver_thread_ids,[native.dispatch.child])||native.exitCode!==0||native.signal!==null||native.timedOut!==false||native.transportErrors?.length!==0)throw Error('retained native identity mismatch');
    if(!live)checkAssigned();
    if(!controlled){
    const allowed=new Set([...assignmentFiles(assignment).map(row=>row.path),assignment.inboxPath]);
    if(!Array.isArray(result.files)||result.files.length!==allowed.size||result.files.some(row=>!allowed.has(row.path)||typeof row.content!=='string')||new Set(result.files.map(row=>row.path)).size!==allowed.size)throw Error('out-of-scope retained result');
    for(const file of result.files){const revision=result.seal.revisions.find(row=>row.path===file.path);if(!revision||revision.sha256!==hash(file.content))throw Error('retained file revision mismatch');}
    }
  }catch(error){failure=error;hostChannel?.block(error);}
  finally{
    try{
      const deadline=Date.now()+30000,cleanup=args=>dockerSync(args,deadline,markStopped);
      // Unique name/image label establish ownership before cleanup, including a
      // docker-client cancellation that left its daemon-side container alive.
      const cidFile=path.join(staging,'container.id');
      const confirmedCreate=fs.existsSync(cidFile)&&/^[a-f0-9]{64}$/.test(read(cidFile).toString().trim());
      const ids=cleanup(['ps','-aq','--filter','name=^/'+name+'$']);
      if(ids){if(!/^[a-f0-9]{12,64}$/.test(ids)||cleanup(['inspect','--format','{{.Image}}',ids])!==image)throw Error('owned container identity mismatch');cleanup(['rm','-f',ids]);}
      if(cleanup(['ps','-aq','--filter','name=^/'+name+'$']))throw Error('owned container remains');
      if(!image&&fs.existsSync(path.join(staging,'image.id')))image=read(path.join(staging,'image.id')).toString().trim();
      const ownedImages=[...new Set(cleanup(['image','ls','-a','--no-trunc','-q','--filter','label=org.smsai.launch='+launchId]).split('\n').filter(Boolean))];
      if(ownedImages.length>16)throw Error('owned image cleanup bound exceeded');
      const parents=new Map();
      for(const id of ownedImages){
        if(!/^sha256:[a-f0-9]{64}$/.test(id)||cleanup(['image','inspect','--format','{{ index .Config.Labels "org.smsai.launch" }}',id])!==launchId)throw Error('owned image cleanup mismatch');
        const parent=cleanup(['image','inspect','--format','{{.Parent}}',id]);
        if(parent&&!/^sha256:[a-f0-9]{64}$/.test(parent))throw Error('owned image parent mismatch');
        parents.set(id,parent);
      }
      while(parents.size){
        const referenced=new Set(parents.values()),leaves=[...parents.keys()].filter(id=>!referenced.has(id));
        if(!leaves.length)throw Error('owned image dependency cycle');
        for(const id of leaves){cleanup(['image','rm','--no-prune',id]);parents.delete(id);}
      }
      if(cleanup(['image','ls','-a','-q','--filter','label=org.smsai.launch='+launchId]))throw Error('owned image remains');
      if(image&&cleanup(['image','ls','-a','--no-trunc','-q']).split('\n').includes(image))throw Error('exact owned image remains');
      if(failure?.operationUnconfirmed&&(operation==='build'||!confirmedCreate))throw Error('daemon operation settlement unconfirmed after '+failure.message);
    }catch(error){cleanupError=error;}
    // Only this launch's freshly created context is disposable. Retain on failed
    // cleanup so the protected parent can reconcile its own resources.
    broker?.close();
    if(!clientsStopped)cleanupError??=Error('owned Docker client termination unresolved');
    if(clientsStopped)durable(path.join(authority,'launch.owner-complete.json'),{version:1,launchId,owner,commandsStopped:true});
    if(!cleanupError)fs.rmSync(staging,{recursive:true});
  }
  if(cleanupError){signal?.removeEventListener('abort',abort);hostChannel?.block(cleanupError);throw Error('launcher cleanup unresolved; retained context '+staging+': '+cleanupError.message);}
  try{
    if(failure)throw failure;
    await new Promise(resolve=>setImmediate(resolve));
    const checkCancelled=()=>{if(signal?.aborted){abort();throw Error('launcher cancelled before completion');}};checkCancelled();
    if(live){const host=await hostChannel.finish(result.native,checkCancelled);result={...result,scope:controlled?'protected-host-stage':'disposable-live-host',host};}
    durable(path.join(authority,'launch.result.json'),result);return result;
  }finally{signal?.removeEventListener('abort',abort);}
}
