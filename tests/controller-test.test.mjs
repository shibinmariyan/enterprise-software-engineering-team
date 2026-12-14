import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {prepareTestSnapshot,runIsolatedTest,reconcileTestContainer} from '../skills/smsai/scripts/controller-test.mjs';
const hash = bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(t) {
  const project=fs.mkdtempSync(path.join(os.tmpdir(),'smsai-test-snapshot-'));
  t.after(()=>fs.rmSync(project,{recursive:true,force:true}));
  fs.writeFileSync(path.join(project,'source.mjs'),'export const value=42;');
  fs.writeFileSync(path.join(project,'.env'),'PRIVATE=not-assigned');
  const assignment={inboxPath:'.agent-team/inbox/qa.json',readFiles:[{path:'source.mjs',expectedSha256:hash('export const value=42;')}]};
  return {project,assignment,canonicalRead:()=>true,assertCurrent:()=>true};
}
test('test snapshot exports only exact authorized bytes and no unassigned secrets',t=>{
  const f=fixture(t), before=fs.readFileSync(path.join(f.project,'source.mjs'));
  const snapshot=prepareTestSnapshot(f);
  assert.equal(snapshot.length,1); assert.equal(snapshot[0].path,'source.mjs');
  assert.deepEqual(Buffer.from(snapshot[0].base64,'base64'),before);
  assert.equal(JSON.stringify(snapshot).includes('PRIVATE'),false);
  assert.deepEqual(fs.readFileSync(path.join(f.project,'source.mjs')),before);
});
test('missing policy acknowledgement fails before opening source bytes',t=>{
  const f=fixture(t);fs.unlinkSync(path.join(f.project,'source.mjs'));
  for(const verdict of [undefined,false]) assert.throws(()=>prepareTestSnapshot({...f,canonicalRead:()=>verdict}),/acknowledgement/);
  assert.throws(()=>prepareTestSnapshot({...f,assertCurrent:()=>false}),/acknowledgement/);
  assert.throws(()=>prepareTestSnapshot({...f,canonicalRead:undefined}),/callbacks/);
});
test('snapshot refuses stale source and assignment changes during export',t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.project,'source.mjs'),'changed');
  assert.throws(()=>prepareTestSnapshot(f),/stale/);
  fs.writeFileSync(path.join(f.project,'source.mjs'),'export const value=42;');
  let calls=0;assert.throws(()=>prepareTestSnapshot({...f,assertCurrent:()=>++calls===1}),/assignment changed/);
});
test('snapshot refuses links, directories, oversized files and authority scopes',t=>{
  for(const kind of ['symlink','hardlink','directory','oversize']){
    const f=fixture(t), file=path.join(f.project,'source.mjs');fs.renameSync(file,path.join(f.project,'other'));
    if(kind==='symlink')fs.symlinkSync('other',file);
    if(kind==='hardlink')fs.linkSync(path.join(f.project,'other'),file);
    if(kind==='directory')fs.mkdirSync(file);
    if(kind==='oversize')fs.writeFileSync(file,Buffer.alloc(1024*1024+1));
    assert.throws(()=>prepareTestSnapshot(f));
  }
  const f=fixture(t);f.assignment.readFiles[0].path='.agent-team/run.json';assert.throws(()=>prepareTestSnapshot(f),/assigned/);
});
test('snapshot refuses linked parents and ambiguous scopes',t=>{
  const f=fixture(t);fs.symlinkSync('.',path.join(f.project,'linked'));
  f.assignment.readFiles[0].path='linked/source.mjs';assert.throws(()=>prepareTestSnapshot(f),/parent/);
  for(const readFiles of [[],null,[{path:'../escape',expectedSha256:'a'.repeat(64)}]])assert.throws(()=>prepareTestSnapshot({...f,assignment:{...f.assignment,readFiles}}));
});
test('test job rejects unpinned images, malformed commands and resource bounds before Docker',async t=>{
  const f=fixture(t), job={snapshot:prepareTestSnapshot(f),command:['node','source.mjs'],image:'sha256:'+'a'.repeat(64),assertCurrent:()=>true};
  for(const change of [{dockerSocket:'tcp://remote:2375'},{dockerSocket:'/run/../remote.sock'},{image:'node:latest'},{image:'--privileged'},{command:[]},{command:['--help']},{command:['node','bad\0arg']},{timeoutMs:0},{timeoutMs:300001},{maxOutputBytes:1},{assertCurrent:()=>false}])await assert.rejects(runIsolatedTest({...job,...change}));
});
test('test job rejects changed snapshot bytes and unsafe paths before Docker',async t=>{
  const f=fixture(t), job={snapshot:prepareTestSnapshot(f),command:['node','source.mjs'],image:'sha256:'+'a'.repeat(64),assertCurrent:()=>true};
  for(const patch of [{base64:Buffer.from('modified').toString('base64')},{path:'../../host'},{path:'.git/config'},{base64:job.snapshot[0].base64+' '},{extra:'unknown'}])await assert.rejects(runIsolatedTest({...job,snapshot:[{...job.snapshot[0],...patch}]}));
});
async function withDocker(t,scenario,run) {
  const f=fixture(t), bin=path.join(f.project,'bin');fs.mkdirSync(bin,{mode:0o700});
  const log=path.join(bin,'calls.jsonl'), script=path.join(bin,'docker');
  const code=`#!${process.execPath}
const fs=require('node:fs');const args=process.argv.slice(4);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
const scenario=${JSON.stringify(scenario)},id='b'.repeat(64),image='sha256:'+'a'.repeat(64);
if(args[0]==='image')console.log(image+'\\n'+(scenario==='volume'?JSON.stringify({'/data':{}}):'null'));
if(args[0]==='create'){if(scenario==='unconfirmed')process.exit(1);console.log(id);}
if(args[0]==='container'&&args[1]==='inspect'){if(scenario==='unconfirmed')process.exit(1);console.log(id+'\\n'+(scenario==='wrong-owner'?'foreign':args.at(-1))+'\\n/'+args.at(-1));}
if(args[0]==='container'&&scenario==='cleanup-failed')process.exit(1);
process.stdin.resume();`;
  fs.writeFileSync(script,code,{mode:0o700});
  const dockerSocket=path.join(bin,'daemon.sock'), server=net.createServer();
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(dockerSocket,resolve);});
  const original=process.env.PATH;process.env.PATH=bin+path.delimiter+original;
  try {
    await run({snapshot:prepareTestSnapshot(f),command:['node','source.mjs'],image:'sha256:'+'a'.repeat(64),dockerSocket,assertCurrent:()=>true},()=>fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[]);
  } finally {process.env.PATH=original;await new Promise(resolve=>server.close(resolve));}
}
test('image inspection rejects declared or malformed volume metadata before create',async t=>{
  await withDocker(t,'volume',async(job,calls)=>{
    await assert.rejects(runIsolatedTest(job),/no declared volumes/);
    assert.deepEqual(calls().map(a=>a[0]),['image']);
  });
});
test('unconfirmed creation cannot start project code or claim verified cleanup',async t=>{
  await withDocker(t,'unconfirmed',async(job,calls)=>{
    const result=await runIsolatedTest(job);
    assert.equal(result.passed,false);assert.equal(result.cleanupVerified,false);
    assert.equal(result.failure,'container-create-unconfirmed');
    assert.equal(calls().some(a=>a[0]==='start'),false);
  });
});
test('assignment change after creation removes confirmed ID without starting code',async t=>{
  await withDocker(t,'normal',async(job,calls)=>{
    let checks=0;const result=await runIsolatedTest({...job,assertCurrent:()=>++checks===1});
    assert.equal(result.passed,false);assert.equal(result.cleanupVerified,true);
    assert.equal(result.failure,'assignment-changed');assert.equal(calls().some(a=>a[0]==='start'),false);
    assert.ok(calls().some(a=>a[0]==='rm'&&a.at(-1)==='b'.repeat(64)));
  });
});
test('zero test exit cannot pass when container absence is unverified',async t=>{
  await withDocker(t,'cleanup-failed',async job=>{
    const result=await runIsolatedTest(job);assert.equal(result.code,0);
    assert.equal(result.passed,false);assert.equal(result.cleanupVerified,false);
  });
});
test('managed execution durably records identity before start and verified cleanup',async t=>{
  await withDocker(t,'normal',async(job,calls)=>{
    const journalDirectory=path.dirname(job.dockerSocket);
    const result=await runIsolatedTest({...job,journalDirectory});assert.equal(result.passed,true);
    const directory=path.join(journalDirectory,fs.readdirSync(journalDirectory).find(name=>name.startsWith('test-container-')));
    const reservation=JSON.parse(fs.readFileSync(path.join(directory,'reservation.json')));
    assert.equal(reservation.name,result.containerName);assert.equal(reservation.dockerSocket,job.dockerSocket);
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory,'created.json'))).id,result.containerId);
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory,'cleanup.json'))).cleanupVerified,true);
    const create=calls().find(args=>args[0]==='create');
    assert.ok(create.includes('org.smsai.test='+result.containerName));
    assert.equal(JSON.stringify(reservation).includes('export const'),false);
    // Reconciliation is idempotent but must still verify container absence.
    assert.equal((await reconcileTestContainer({directory,dockerSocket:job.dockerSocket})).cleanupVerified,true);
  });
});
test('recovery refuses a foreign container without removing it',async t=>{
  await withDocker(t,'wrong-owner',async(job,calls)=>{
    const journalDirectory=path.dirname(job.dockerSocket);await runIsolatedTest({...job,journalDirectory});
    const directory=path.join(journalDirectory,fs.readdirSync(journalDirectory).find(name=>name.startsWith('test-container-'))),before=calls().length;
    await assert.rejects(reconcileTestContainer({directory,dockerSocket:job.dockerSocket}),/ownership/);
    assert.equal(calls().slice(before).some(args=>args[0]==='rm'),false);
  });
});
test('recovery retains an unconfirmed create reservation despite apparent absence',async t=>{
  await withDocker(t,'unconfirmed',async(job)=>{
    const journalDirectory=path.dirname(job.dockerSocket);await runIsolatedTest({...job,journalDirectory});
    const directory=path.join(journalDirectory,fs.readdirSync(journalDirectory).find(name=>name.startsWith('test-container-')));
    // No created record exists. A matching immutable ID returned by inspect can
    // reconcile an interrupted create; a failed inspect cannot prove absence.
    const script=path.join(journalDirectory,'docker');fs.writeFileSync(script,`#!${process.execPath}\nprocess.exit(1);`,{mode:0o700});
    assert.deepEqual(await reconcileTestContainer({directory,dockerSocket:job.dockerSocket}),{cleanupVerified:false,reason:'container-create-unconfirmed'});
    assert.equal(fs.existsSync(path.join(directory,'cleanup.json')),false);
  });
});
test('recovery can reconcile creation interrupted before its immutable ID was recorded',async t=>{
  await withDocker(t,'normal',async(job)=>{
    const journalDirectory=path.dirname(job.dockerSocket);await runIsolatedTest({...job,journalDirectory});
    const directory=path.join(journalDirectory,fs.readdirSync(journalDirectory).find(name=>name.startsWith('test-container-')));
    fs.unlinkSync(path.join(directory,'created.json'));fs.unlinkSync(path.join(directory,'cleanup.json'));
    assert.equal((await reconcileTestContainer({directory,dockerSocket:job.dockerSocket})).cleanupVerified,true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory,'created.json'))).id,'b'.repeat(64));
  });
});
test('recovery rejects unsafe records and a changed daemon before invoking Docker',async t=>{
  await withDocker(t,'normal',async(job,calls)=>{
    const journalDirectory=path.dirname(job.dockerSocket);await runIsolatedTest({...job,journalDirectory});
    const directory=path.join(journalDirectory,fs.readdirSync(journalDirectory).find(name=>name.startsWith('test-container-'))),before=calls().length;
    await assert.rejects(reconcileTestContainer({directory,dockerSocket:job.dockerSocket+'-missing'}));
    const created=path.join(directory,'created.json');fs.chmodSync(created,0o644);
    await assert.rejects(reconcileTestContainer({directory,dockerSocket:job.dockerSocket}),/unsafe/);
    assert.equal(calls().length,before);
  });
});

test('trusted cleanup survives actual controller SIGKILL without accepting native work',async t=>{
  await withDocker(t,'normal',async(job,calls)=>{
    const directory=path.join(path.dirname(job.dockerSocket),'orphan-journal');fs.mkdirSync(directory,{mode:0o700});
    const name='smsai-test-12345678-1234-1234-1234-123456789abc';
    for(const [file,record] of Object.entries({
      'reservation.json':{version:1,name,dockerSocket:job.dockerSocket,image:job.image},
      'created.json':{version:1,id:'b'.repeat(64)},
      'native.claim.json':{unresolved:true},
    }))fs.writeFileSync(path.join(directory,file),JSON.stringify(record),{mode:0o600});
    const moduleURL=new URL('../skills/smsai/scripts/controller-test-supervisor.mjs',import.meta.url).href;
    const code=`import {startTestCleanupSupervisor} from ${JSON.stringify(moduleURL)};await startTestCleanupSupervisor(${JSON.stringify({directory,dockerSocket:job.dockerSocket})});process.send({ready:true});setInterval(()=>{},1000);`;
    const worker=spawn(process.execPath,['--input-type=module','-e',code],{stdio:['ignore','ignore','inherit','ipc']});
    const exited=new Promise(resolve=>worker.once('exit',(code,signal)=>resolve({code,signal})));
    try {
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('fixture controller startup timeout')),5000);
        worker.once('message',message=>{clearTimeout(timer);message.ready?resolve():reject(Error('fixture startup failed'));});
        worker.once('error',error=>{clearTimeout(timer);reject(error);});
      });
      worker.kill('SIGKILL');assert.equal((await exited).signal,'SIGKILL');
      const resultFile=path.join(directory,'supervisor.json'),deadline=Date.now()+5000;
      while(!fs.existsSync(resultFile)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
      const result=JSON.parse(fs.readFileSync(resultFile));
      assert.equal(result.reason,'controller-disconnected');assert.equal(result.cleanupVerified,true);
      assert.ok(calls().some(args=>args[0]==='rm'&&args.at(-1)==='b'.repeat(64)));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory,'native.claim.json'))),{unresolved:true});
      assert.equal(fs.existsSync(path.join(directory,'native.done.json')),false);
    }finally{if(worker.exitCode===null&&worker.signalCode===null){worker.kill('SIGKILL');await exited;}}
  });
});

for(const boundary of ['startup','release'])test(`stalled supervisor ${boundary} fails closed within its shutdown bound`,async t=>{
  await withDocker(t,'normal',async(job,calls)=>{
    const journalDirectory=path.dirname(job.dockerSocket),preload=path.join(journalDirectory,'stall.cjs');
    // Stop only this fixture's trusted supervisor, before its IPC handler is
    // installed or while it receives release. The parent must kill it, not hang.
    fs.writeFileSync(preload,`if(process.argv[1]?.endsWith('/controller-test-supervisor.mjs')){${boundary==='startup'?"process.kill(process.pid,'SIGSTOP');":"process.on('message',m=>{if(m?.release)process.kill(process.pid,'SIGSTOP');});"}}`);
    const prior=process.env.NODE_OPTIONS;process.env.NODE_OPTIONS='--require='+preload;
    const started=Date.now();
    try {
      await assert.rejects(runIsolatedTest({...job,journalDirectory}),/supervisor/);
      assert.ok(Date.now()-started<6500,'stalled supervisor exceeded bounded wait');
      if(boundary==='startup')assert.equal(calls().some(args=>args[0]==='create'),false);
      else {
        const directory=path.join(journalDirectory,fs.readdirSync(journalDirectory).find(name=>name.startsWith('test-container-')));
        assert.equal(JSON.parse(fs.readFileSync(path.join(directory,'cleanup.json'))).cleanupVerified,true);
        assert.equal(fs.existsSync(path.join(directory,'supervisor.json')),false);
      }
    }finally{if(prior===undefined)delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=prior;}
  });
});
