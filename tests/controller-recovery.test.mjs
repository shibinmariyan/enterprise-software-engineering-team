import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync,fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {reconcileControlledLaunch,startSupervisedControlledLaunch} from '../skills/smsai/scripts/controller-recovery.mjs';
import {SYNTHETIC_NATIVE_IMAGE} from '../skills/smsai/scripts/controller-launcher.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const put=(file,value)=>fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value)+'\n',{mode:0o600});
test('supervisor preabort creates no helper and fixed launch failures expose no configuration',async()=>{
  const controller=new AbortController();controller.abort();
  await assert.rejects(startSupervisedControlledLaunch({signal:controller.signal,task:'PRIVATE_TASK_SENTINEL'}),/controlled launch failed/);
  try{await startSupervisedControlledLaunch({mode:'invalid',task:'PRIVATE_TASK_SENTINEL',provider:{apiKey:'PRIVATE_KEY_SENTINEL'}});assert.fail('invalid launch accepted');}
  catch(error){assert.match(error.message,/controlled launch failed/);assert.doesNotMatch(error.message,/PRIVATE_|invalid/);}
});
test('fixed supervisor waits for explicit start; disconnected parent cannot start a launch',async()=>{
  const file=fileURLToPath(new URL('../skills/smsai/scripts/controller-recovery.mjs',import.meta.url));
  const child=fork(file,['--smsai-launch-supervisor'],{stdio:['ignore','ignore','ignore','ipc'],execArgv:[],env:{HOME:os.homedir(),PATH:process.env.PATH}});
  const exited=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}));});
  await new Promise((resolve,reject)=>{child.once('message',m=>m?.type==='ready'?resolve():reject(Error('unexpected gate message')));child.once('error',reject);});
  child.disconnect();assert.deepEqual(await exited,{code:0,signal:null});
});
// Contract fixtures use the real filesystem/durability primitive and a modeled
// daemon. They establish no Docker/native execution or stage acceptance evidence.
function fixture(t){
  const launchId=randomUUID(),root=fs.mkdtempSync(path.join(os.tmpdir(),'smsai-recovery-test-'));
  const authority=path.join(root,'authority');fs.mkdirSync(authority,{mode:0o700});
  const contextDirectory=fs.mkdtempSync('/tmp/smsai-launch-'+launchId+'-');
  t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(contextDirectory,{recursive:true,force:true});});
  fs.mkdirSync(path.join(contextDirectory,'input'),{mode:0o700});
  const transport='// offline modeled transport\n',assignment={run:'fixture',stage:'backend',attempt:'backend:1',role:'backend-engineer',
    inboxPath:'.agent-team/runs/fixture/inbox/backend.json',files:[{path:'src/app.js',expectedSha256:'absent'}]};
  const spec={mode:'foreground-synthetic-export',authority,assignment,snapshot:[]};
  put(path.join(contextDirectory,'input/spec.json'),spec);put(path.join(contextDirectory,'input/transport.mjs'),transport);
  put(path.join(contextDirectory,'Dockerfile'),'FROM '+SYNTHETIC_NATIVE_IMAGE+'\nLABEL org.smsai.launch="'+launchId+'"\nCOPY input /opt/input\n');
  const owner={version:1,pid:process.pid,startTime:fs.readFileSync('/proc/self/stat','utf8').split(') ')[1].split(' ')[19],bootId:fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()};
  const intent={version:1,owner,launchId,scope:spec.mode,assignment,image:SYNTHETIC_NATIVE_IMAGE,transportSha256:hash(transport),snapshotSha256:hash('[]')};
  put(path.join(authority,'launch.intent.json'),intent);
  // Constructed lifecycle proof for this verifier-contract fixture; not native
  // launcher evidence. Daemon timing below is separately modeled or exercised.
  const markStopped=()=>put(path.join(authority,'launch.owner-complete.json'),{version:1,launchId,owner:intent.owner,commandsStopped:true});
  markStopped();
  const id='a'.repeat(64),image='sha256:'+'b'.repeat(64),name='smsai-synthetic-'+launchId;
  const daemon={container:null,images:new Map(),parents:new Map(),commands:[],failRemove:false,failList:false,retainImage:false};
  const execute=async(args,limits)=>{
    assert.ok(limits.timeoutMs>0&&limits.timeoutMs<=10000);assert.equal(limits.maxOutputBytes,262144);
    daemon.commands.push([...args]);
    if(args[0]==='container'&&args[1]==='ls'){
      if(daemon.failList)throw Error('modeled daemon unavailable');
      const filter=args[args.indexOf('--filter')+1],c=daemon.container;
      return c&&(filter==='name=^/'+c.name+'$'||filter==='id='+c.id)?c.id+'\n':'';
    }
    if(args[0]==='container'&&args[1]==='inspect'){
      const c=daemon.container;assert.ok(c);assert.equal(args.at(-1),c.id);return [c.id,'/'+c.name,c.image].join('\n');
    }
    if(args[0]==='image'&&args[1]==='inspect')return args.includes('{{.Parent}}')?(daemon.parents.get(args.at(-1))??''):daemon.images.get(args.at(-1))??'';
    if(args[0]==='image'&&args[1]==='ls')return args.includes('-a')?[...daemon.images].filter(([,label])=>label===launchId).map(([key])=>key).join('\n'):'';
    if(args[0]==='rm'){
      if(daemon.failRemove)throw Error('modeled remove failure');assert.equal(args.at(-1),daemon.container.id);daemon.container=null;return '';
    }
    if(args[0]==='image'&&args[1]==='rm'){
      assert.ok(args.includes('--no-prune'));const image=args.at(-1);
      if([...daemon.parents].some(([child,parent])=>parent===image&&daemon.images.has(child)))throw Error('modeled dependent image conflict');
      if(!daemon.retainImage)daemon.images.delete(image);return '';
    }
    throw Error('unexpected modeled command '+JSON.stringify(args));
  };
  const create=({recorded=false}={})=>{
    daemon.container={id,name,image};daemon.images.set(image,launchId);
    put(path.join(contextDirectory,'image.id'),image+'\n');if(recorded)put(path.join(contextDirectory,'container.id'),id+'\n');
  };
  const recover=()=>reconcileControlledLaunch({authority,contextDirectory},{execute});
  const outcomes=()=>fs.readdirSync(authority).filter(file=>/^launch\.recovery\.[a-f0-9-]+\.json$/.test(file)).map(file=>JSON.parse(fs.readFileSync(path.join(authority,file))));
  return {authority,contextDirectory,intent,spec,id,image,name,daemon,create,recover,outcomes,execute,markStopped};
}

test('missing, stale or malformed stopped-client proof refuses all daemon access',async t=>{
  for(const fault of ['missing','legacy','dead-owner','launch','owner','false','extra','malformed','linked']){
    const x=fixture(t);x.create({recorded:true});const file=path.join(x.authority,'launch.owner-complete.json');
    if(fault==='missing')fs.unlinkSync(file);
    if(fault==='legacy'){delete x.intent.owner;put(path.join(x.authority,'launch.intent.json'),x.intent);}
    if(fault==='dead-owner'){x.intent.owner.pid=2147483647;put(path.join(x.authority,'launch.intent.json'),x.intent);fs.unlinkSync(file);}
    if(['launch','owner','false','extra'].includes(fault)){
      const proof=JSON.parse(fs.readFileSync(file));
      if(fault==='launch')proof.launchId=randomUUID();
      if(fault==='owner')proof.owner.startTime='1';
      if(fault==='false')proof.commandsStopped=false;
      if(fault==='extra')proof.unreviewed=true;
      put(file,proof);
    }
    if(fault==='malformed')put(file,'{');
    if(fault==='linked'){fs.unlinkSync(file);fs.symlinkSync(path.join(x.authority,'launch.intent.json'),file);}
    const result=await x.recover();assert.equal(result.cleanupVerified,false,fault);
    assert.equal(x.daemon.commands.length,0,fault);assert.equal(x.outcomes().length,1,fault);
    assert.ok(x.daemon.container,fault);
  }
});

test('durable matching completion permits live parent but never establishes daemon settlement',async t=>{
  const x=fixture(t);assert.equal(x.intent.owner.pid,process.pid);
  const result=await x.recover();assert.equal(result.launcherCommandsStopped,true);
  assert.equal(result.cleanupVerified,false);assert.equal(result.reason,'daemon-settlement-unconfirmed');
});

test('delayed create stays unresolved on absence, then explicit retry observes ownership and cleans',async t=>{
  const x=fixture(t),first=await x.recover();
  assert.equal(first.cleanupVerified,false);assert.equal(first.reason,'daemon-settlement-unconfirmed');
  assert.equal(x.outcomes().length,1);assert.ok(fs.existsSync(x.contextDirectory));
  assert.ok(!fs.existsSync(path.join(x.authority,'launch.recovery.created.json')));
  x.create();const result=await x.recover();
  assert.equal(result.cleanupVerified,true);assert.deepEqual(result.removedContainers,[x.id]);assert.deepEqual(result.removedImages,[x.image]);
  assert.equal(x.daemon.container,null);assert.equal(x.daemon.images.size,0);assert.equal(x.outcomes().length,2);
  const again=await x.recover();assert.equal(again.cleanupVerified,true);assert.deepEqual(again.removedContainers,[]);
  assert.ok(fs.existsSync(path.join(x.authority,'launch.intent.json')));assert.ok(fs.existsSync(x.contextDirectory));
});

test('unconfirmed build remains unresolved even after repeated absence and labeled image cleanup',async t=>{
  const x=fixture(t);x.daemon.images.set(x.image,x.intent.launchId);put(path.join(x.contextDirectory,'image.id'),x.image);
  const first=await x.recover();assert.equal(first.cleanupVerified,false);assert.deepEqual(first.removedImages,[x.image]);
  const second=await x.recover();assert.equal(second.cleanupVerified,false);assert.equal(second.reason,'daemon-settlement-unconfirmed');
  assert.ok(fs.existsSync(x.contextDirectory));
});

test('valid launcher CID confirms already auto-removed container without inventing a removal',async t=>{
  const x=fixture(t);x.create({recorded:true});x.daemon.container=null;
  const result=await x.recover();assert.equal(result.cleanupVerified,true);assert.deepEqual(result.removedContainers,[]);
  assert.ok(x.daemon.commands.some(args=>args.includes('id='+x.id)));
});

test('failed removal records durable unresolved result and creation acknowledgment enables retry',async t=>{
  const x=fixture(t);x.create();x.daemon.failRemove=true;
  const failed=await x.recover();assert.equal(failed.cleanupVerified,false);assert.match(failed.error,/remove failure/);
  assert.ok(fs.existsSync(path.join(x.authority,'launch.recovery.created.json')));assert.equal(x.outcomes().length,1);
  x.daemon.failRemove=false;const recovered=await x.recover();assert.equal(recovered.cleanupVerified,true);
});

test('substituted name, image label or recorded CID cannot authorize destructive cleanup',async t=>{
  for(const fault of ['name','label','cid']){
    const x=fixture(t);x.create({recorded:true});
    if(fault==='name')x.daemon.container.name='some-other-owned-name';
    if(fault==='label')x.daemon.images.set(x.image,'other-launch');
    if(fault==='cid')put(path.join(x.contextDirectory,'container.id'),'c'.repeat(64));
    const result=await x.recover();assert.equal(result.cleanupVerified,false,fault);
    assert.ok(!x.daemon.commands.some(args=>args[0]==='rm'||args[1]==='rm'),fault);
    assert.ok(x.daemon.container,fault);
  }
});

test('daemon errors and resources remaining after removal never become confirmed success',async t=>{
  for(const fault of ['daemon','image']){
    const x=fixture(t);x.create({recorded:true});
    if(fault==='daemon')x.daemon.failList=true;else x.daemon.retainImage=true;
    const result=await x.recover();assert.equal(result.cleanupVerified,false);assert.equal(result.reason,'reconciliation-failed');
    assert.equal(x.outcomes().at(-1).cleanupVerified,false);assert.ok(fs.existsSync(x.contextDirectory));
  }
});

test('context provenance substitution and symbolic files reject before Docker commands',async t=>{
  for(const fault of ['spec','transport','dockerfile','symlink']){
    const x=fixture(t);
    if(fault==='spec')put(path.join(x.contextDirectory,'input/spec.json'),{...x.spec,assignment:{...x.spec.assignment,attempt:'backend:2'}});
    if(fault==='transport')put(path.join(x.contextDirectory,'input/transport.mjs'),'changed');
    if(fault==='dockerfile')put(path.join(x.contextDirectory,'Dockerfile'),'FROM unrelated\n');
    if(fault==='symlink'){const file=path.join(x.contextDirectory,'input/transport.mjs');fs.unlinkSync(file);fs.symlinkSync(path.join(x.contextDirectory,'Dockerfile'),file);}
    await assert.rejects(x.recover,/provenance|ownership|symbolic/);assert.equal(x.daemon.commands.length,0);
  }
});

test('malformed CID and corrupt durable creation acknowledgment fail closed',async t=>{
  for(const fault of ['cid','ack']){
    const x=fixture(t);x.create();
    if(fault==='cid')put(path.join(x.contextDirectory,'container.id'),'');
    else put(path.join(x.authority,'launch.recovery.created.json'),{version:1,launchId:x.intent.launchId,contextSha256:'wrong',id:x.id,image:x.image});
    const result=await x.recover();assert.equal(result.cleanupVerified,false);assert.equal(x.daemon.commands.length,0);
  }
});

test('exclusive recovery lock prevents competing cleanup and does not remove another owner lock',async t=>{
  const x=fixture(t),lock=path.join(x.authority,'launch.recovery.lock');fs.mkdirSync(lock,{mode:0o700});
  await assert.rejects(x.recover,{code:'EEXIST'});assert.equal(x.daemon.commands.length,0);assert.ok(fs.existsSync(lock));
});

test('oversized or ambiguous daemon identity responses fail before destructive commands',async t=>{
  for(const output of ['a'.repeat(64)+'\n'+'c'.repeat(64),'a'.repeat(262145)]){
    const x=fixture(t);let calls=0;
    const result=await reconcileControlledLaunch({authority:x.authority,contextDirectory:x.contextDirectory},{execute:async()=>{calls++;return output;}});
    assert.equal(result.cleanupVerified,false);assert.equal(calls,1);assert.equal(result.reason,'reconciliation-failed');
    assert.equal(x.outcomes().length,1);
  }
});

test('host scope uses the same ownership rules and unknown activation scopes fail closed',async t=>{
  const x=fixture(t);x.intent.scope=x.spec.mode='foreground-synthetic-host';
  put(path.join(x.authority,'launch.intent.json'),x.intent);put(path.join(x.contextDirectory,'input/spec.json'),x.spec);
  x.create();assert.equal((await x.recover()).cleanupVerified,true);
  const y=fixture(t);y.intent.scope='production';put(path.join(y.authority,'launch.intent.json'),y.intent);
  await assert.rejects(y.recover,/invalid launch intent/);assert.equal(y.daemon.commands.length,0);
});

test('protected live scope binds exact empty snapshot, models, task and catalog without transport',async t=>{
  for(const fault of ['none','snapshot','models','task','catalog','transport','transport-digest']){
    const x=fixture(t);x.intent.scope=x.spec.mode='foreground-controlled';
    x.spec.models={opus:'test-model',sonnet:'test-model'};x.spec.task='Bounded offline contract task';x.spec.catalog='{"models":[]}';
    x.intent.models=structuredClone(x.spec.models);x.intent.provider={endpoint:'https://example.invalid/v1/responses',timeoutMs:15000,allowLoopbackTest:false};
    x.intent.taskSha256=hash(x.spec.task);x.intent.catalogSha256=hash(x.spec.catalog);delete x.intent.transportSha256;
    fs.unlinkSync(path.join(x.contextDirectory,'input/transport.mjs'));
    if(fault==='snapshot')x.spec.snapshot=[{path:'/tmp/unexpected',content:''}];
    if(fault==='models')x.spec.models.opus='other-model';
    if(fault==='task')x.spec.task+=' changed';
    if(fault==='catalog')x.spec.catalog+=' ';
    if(fault==='transport')put(path.join(x.contextDirectory,'input/transport.mjs'),'unexpected');
    if(fault==='transport-digest')x.intent.transportSha256=hash('unexpected');
    put(path.join(x.authority,'launch.intent.json'),x.intent);put(path.join(x.contextDirectory,'input/spec.json'),x.spec);
    x.create({recorded:true});
    if(fault==='none'){assert.equal((await x.recover()).cleanupVerified,true);}
    else{await assert.rejects(x.recover,/provenance/);assert.equal(x.daemon.commands.length,0,fault);}
  }
});

test('labeled intermediate images are removed child-first without pruning unowned base',async t=>{
  const x=fixture(t);x.create({recorded:true});const parent='sha256:'+'d'.repeat(64);
  x.daemon.images.clear();x.daemon.images.set(parent,x.intent.launchId);x.daemon.images.set(x.image,x.intent.launchId);
  x.daemon.parents.set(x.image,parent);x.daemon.parents.set(parent,SYNTHETIC_NATIVE_IMAGE);
  const result=await x.recover();assert.equal(result.cleanupVerified,true);
  assert.deepEqual(result.removedImages,[x.image,parent]);assert.ok(!result.removedImages.includes(SYNTHETIC_NATIVE_IMAGE));
});

// Explicit opt-in disposable offline Docker acceptance. This exercises real
// image/container ownership and default transport, not native stage completion.
test('actual offline Docker later-create reconciliation retains uncertainty then removes only owned resources',
  {skip:process.env.SMSAI_RECOVERY_DOCKER_ACCEPTANCE!=='1'},async t=>{
    assert.equal(Number(process.versions.node.split('.')[0]),22);
    const x=fixture(t);x.intent.scope=x.spec.mode='foreground-synthetic-host';
    put(path.join(x.authority,'launch.intent.json'),x.intent);put(path.join(x.contextDirectory,'input/spec.json'),x.spec);
    const docker=args=>{
      const r=spawnSync('/usr/local/bin/docker',args,{env:{PATH:process.env.PATH,HOME:os.homedir(),DOCKER_HOST:'unix://'+path.join(os.homedir(),'.docker/desktop/docker.sock'),DOCKER_BUILDKIT:'0'},encoding:'utf8',timeout:30000,maxBuffer:262144});
      if(r.error||r.status!==0)throw Error('acceptance Docker failed: '+(r.error?.message??r.stderr));return r.stdout.trim();
    };
    let image,cid;
    // Fallback uses captured exact IDs, independent of fixture path retention.
    t.after(()=>{
      if(cid){const present=docker(['container','ls','-a','--no-trunc','--filter','id='+cid,'--format','{{.ID}}']);
        if(present){assert.equal(present,cid);assert.equal(docker(['container','inspect','--format','{{.Name}}\n{{.Image}}',cid]),'/'+x.name+'\n'+image);docker(['rm','-f',cid]);}}
      if(image){const present=docker(['image','ls','-a','--no-trunc','-q','--filter','label=org.smsai.launch='+x.intent.launchId]);
        for(const owned of new Set(present.split('\n').filter(Boolean))){assert.match(owned,/^sha256:[a-f0-9]{64}$/);assert.equal(docker(['image','inspect','--format','{{ index .Config.Labels "org.smsai.launch" }}',owned]),x.intent.launchId);docker(['image','rm',owned]);}}
    });
    const recover=()=>reconcileControlledLaunch({authority:x.authority,contextDirectory:x.contextDirectory});
    fs.unlinkSync(path.join(x.authority,'launch.owner-complete.json'));
    const absent=await recover();assert.equal(absent.cleanupVerified,false);assert.equal(absent.reason,'launcher-client-stop-unconfirmed');
    docker(['build','--force-rm','--pull=false','--network=none','--iidfile',path.join(x.contextDirectory,'image.id'),x.contextDirectory]);
    image=fs.readFileSync(path.join(x.contextDirectory,'image.id'),'utf8').trim();assert.match(image,/^sha256:[a-f0-9]{64}$/);
    cid=docker(['run','--detach','--name',x.name,'--pull=never','--network','none','--read-only','--pids-limit','32','--memory','128m','--cpus','0.5','--cap-drop','ALL','--entrypoint','node',image,'-e','setTimeout(()=>{},60000)']);
    assert.match(cid,/^[a-f0-9]{64}$/);assert.equal(docker(['container','inspect','--format','{{.State.Running}}',cid]),'true');
    assert.equal(fs.existsSync(path.join(x.contextDirectory,'container.id')),false);
    // This is constructed stopped-client proof after the test's creation commands
    // return, not an actual launcher/native lifecycle acceptance claim.
    x.markStopped();
    const result=await recover();assert.equal(result.cleanupVerified,true,JSON.stringify(result));assert.deepEqual(result.removedContainers,[cid]);assert.ok(result.removedImages.includes(image));
    assert.equal((await recover()).cleanupVerified,true);assert.ok(fs.existsSync(x.contextDirectory));
    assert.equal(docker(['container','ls','-a','--no-trunc','--filter','id='+cid,'--format','{{.ID}}']),'');
    assert.equal(docker(['image','ls','-a','--no-trunc','-q','--filter','label=org.smsai.launch='+x.intent.launchId]),'');
    const inspected=spawnSync('/usr/local/bin/docker',['--host','unix://'+path.join(os.homedir(),'.docker/desktop/docker.sock'),'image','inspect',image],{encoding:'utf8',timeout:10000,maxBuffer:262144});
    assert.equal(inspected.status,1);assert.match(inspected.stderr,/No such image/);
  });

// Actual local Docker lifecycle acceptance; stalled deterministic transport,
// no model/provider call and no application/stage-success claim.
test('actual parent SIGKILL leaves supervisor responsible for owned Docker cleanup',{skip:process.env.SMSAI_RECOVERY_DOCKER_ACCEPTANCE!=='1',timeout:180000},async t=>{
  assert.match(process.version,/^v22\./);
  const {project,TMP}=await import('./regression/harness.mjs');
  const f=project().start().planned();f.must('begin','backend');
  fs.chmodSync(f.dir,0o700);for(const key of ['HOME','AGENT_TEAM_STATE'])fs.chmodSync(f.env[key],0o700);
  const authority=path.join(TMP,'recovery-supervisor-'+path.basename(f.dir));fs.mkdirSync(authority,{mode:0o700});
  const runDir=f.runDir,state=JSON.parse(fs.readFileSync(path.join(runDir,'run.json'))),source='backend/src/approvals/approval.service.js';
  const before=fs.readFileSync(f.file(source)),approvalFile=path.join(f.decided,'approvals/plan.json');
  const assignment={run:state.id,stage:'backend',attempt:state.stages.backend.spans.at(-1).id,role:'herbie',path:source,expectedSha256:hash(before),inboxPath:path.relative(f.dir,path.join(runDir,'inbox/backend.json')),approvalSha256:hash(fs.readFileSync(approvalFile)),approvedFiles:state.approvedFiles};
  const script="import http from 'node:http';http.createServer(async(req,res)=>{for await(const c of req){} }).listen(8123,'127.0.0.1',()=>process.stdout.write('READY\\n'));";
  const transportScript=path.join(TMP,'recovery-stalled-transport.mjs');put(transportScript,script);
  const options={mode:'foreground-synthetic-host',disposableRoot:TMP,project:f.dir,authority,assignment,approvalFile,environment:Object.fromEntries(['HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS'].map(key=>[key,f.env[key]])),transportScript,transportSha256:hash(script),timeoutMs:60000};
  const moduleURL=new URL('../skills/smsai/scripts/controller-recovery.mjs',import.meta.url).href;
  const parentFile=path.join(TMP,'recovery-parent.mjs');put(parentFile,`import {startSupervisedControlledLaunch} from ${JSON.stringify(moduleURL)};try{await startSupervisedControlledLaunch(${JSON.stringify(options)});}catch{process.exitCode=1;}`);
  const parent=fork(parentFile,[],{stdio:'ignore',execArgv:[],env:{HOME:os.homedir(),PATH:path.dirname(process.execPath)+':/usr/bin:/bin'}});
  let parentExited=false;const exited=new Promise(resolve=>parent.once('exit',()=>{parentExited=true;resolve();}));
  t.after(()=>{if(!parentExited)parent.kill('SIGKILL');});
  const docker=args=>{const r=spawnSync('/usr/local/bin/docker',args,{env:{HOME:os.homedir(),PATH:process.env.PATH,DOCKER_HOST:'unix://'+path.join(os.homedir(),'.docker/desktop/docker.sock')},encoding:'utf8',timeout:10000,maxBuffer:262144});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
  const until=async(check,ms)=>{const end=Date.now()+ms;while(Date.now()<end){if(check())return;await new Promise(resolve=>setTimeout(resolve,100));}assert.fail('bounded lifecycle observation timed out');};
  const intentFile=path.join(authority,'launch.intent.json');await until(()=>fs.existsSync(intentFile),20000);
  const intent=JSON.parse(fs.readFileSync(intentFile));let cid;
  await until(()=>{cid=docker(['container','ls','--no-trunc','--filter','name=^/smsai-synthetic-'+intent.launchId+'$','--format','{{.ID}}']);return /^[a-f0-9]{64}$/.test(cid);},90000);
  assert.equal(parent.kill('SIGKILL'),true);await exited;
  const markerFile=path.join(authority,'launch.owner-complete.json');await until(()=>fs.existsSync(markerFile),60000);
  assert.deepEqual(JSON.parse(fs.readFileSync(markerFile)),{version:1,launchId:intent.launchId,owner:intent.owner,commandsStopped:true});
  assert.equal(docker(['container','ls','-a','--no-trunc','--filter','id='+cid,'--format','{{.ID}}']),'');
  assert.equal(docker(['image','ls','-a','--no-trunc','-q','--filter','label=org.smsai.launch='+intent.launchId]),'');
  assert.equal(fs.existsSync(path.join(authority,'launch.result.json')),false);
  const attemptDirectory=path.join(authority,'attempt-'+hash(JSON.stringify([assignment.run,assignment.stage,assignment.attempt])));
  assert.equal(fs.existsSync(path.join(attemptDirectory,'stage-completion.seal.json')),false);
  assert.equal(fs.existsSync(path.join(runDir,'receipts/backend.json')),false);
  assert.deepEqual(fs.readFileSync(f.file(source)),before);
});
