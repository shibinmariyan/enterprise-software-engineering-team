import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createEffects} from '../skills/smsai/scripts/controller-effects.mjs';
import {approvedFileProblem} from '../skills/smsai/scripts/approved-files.mjs';
import {MAX_CONTENT_BYTES,assignmentFiles} from '../skills/smsai/scripts/controller-scope.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');

test('explicit file scope accepts 256 unique entries and refuses the 257th',()=>{
  const assignment={inboxPath:'inbox/backend.json',files:Array.from({length:256},(_,i)=>({path:`src/file-${i}.js`,expectedSha256:'absent'}))};
  assert.equal(assignmentFiles(assignment).length,256);
  assignment.files.push({path:'src/overflow.js',expectedSha256:'absent'});
  assert.throws(()=>assignmentFiles(assignment),/invalid assigned/);
});
function fixture(t, canonical = () => true, configure = () => {}, testRuntime) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-effects-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const authority=path.join(dir,'authority'); fs.mkdirSync(authority,{mode:0o700});
  fs.mkdirSync(path.join(dir,'inbox'));
  fs.writeFileSync(path.join(dir,'source.js'),'before',{mode:0o640});
  const approvalFile=path.join(authority,'approval.json'); fs.writeFileSync(approvalFile,'approved');
  const stateFile=path.join(authority,'run.json');
  const state={id:'run-1',status:'active',stages:{backend:{status:'running',spans:[{id:'backend:1'}]}},approvedFiles:{from:'plan.md',files:[{glob:'source.js',mark:'modify',roles:['herbie']}]}};
  fs.writeFileSync(stateFile,JSON.stringify(state));
  const assignment={run:state.id,stage:'backend',attempt:'backend:1',role:'herbie',path:'source.js',inboxPath:'inbox/backend.json',expectedSha256:hash('before'),approvalSha256:hash('approved'),approvedFiles:state.approvedFiles};
  configure({dir,assignment,state});
  fs.writeFileSync(stateFile,JSON.stringify(state));
  const engine=createEffects({project:dir,authority,assignment,stateFile,approvalFile,canonical,testRuntime});
  engine.bind({session:'session',agent:'child'});
  const args={path:'source.js',expectedSha256:hash('before'),content:'after'};
  const event={session_id:'session',agent_id:'child',tool_use_id:'write',tool_input:args};
  const ack={...event,tool_response:{content:[{type:'text',text:'replacement-applied'}]}};
  return {dir,engine,args,event,ack,state,stateFile,approvalFile,assignment};
}

test('multi-file assignment creates approved files and permits revision-bound incremental edits',t=>{
  const f=fixture(t,()=>true,({assignment,state})=>{
    assignment.files=[{path:assignment.path,expectedSha256:assignment.expectedSha256},{path:'new.js',expectedSha256:'absent'}];
    delete assignment.path;delete assignment.expectedSha256;
    state.approvedFiles.files.push({glob:'new.js',mark:'new',roles:['herbie']},{glob:assignment.inboxPath,mark:'new',roles:['herbie']});
  });
  const write=(id,args)=>{
    const event={...f.event,tool_use_id:id,tool_input:args};
    f.engine.apply(args,event);f.engine.acknowledge({...event,tool_response:f.ack.tool_response});
  };
  write('initial',f.args);
  write('new',{path:'new.js',expectedSha256:'absent',content:'created'});
  assert.throws(()=>write('stale',{...f.args,content:'stale edit'}),/revision mismatch/);
  write('incremental',{...f.args,expectedSha256:hash('after'),content:'final'});
  write('handoff',{path:f.assignment.inboxPath,expectedSha256:'absent',content:'{}'});
  assert.equal(f.engine.ready(),true);
  assert.equal(fs.readFileSync(path.join(f.dir,'source.js'),'utf8'),'final');
  assert.equal(fs.readFileSync(path.join(f.dir,'new.js'),'utf8'),'created');
  assert.equal(fs.statSync(path.join(f.dir,'new.js')).mode&0o777,0o644);
  assert.throws(()=>write('handoff-again',{path:f.assignment.inboxPath,expectedSha256:hash('{}'),content:'changed'}),/already written/);
});

test('absent assignments refuse existing files and dangling symlinks without claiming',t=>{
  for(const kind of ['file','symlink']){
    const f=fixture(t,()=>true,({dir,assignment,state})=>{
      assignment.files=[{path:'new.js',expectedSha256:'absent'}];delete assignment.path;delete assignment.expectedSha256;
      state.approvedFiles.files.push({glob:'new.js',mark:'new',roles:['herbie']});
      if(kind==='file')fs.writeFileSync(path.join(dir,'new.js'),'existing');
      else fs.symlinkSync('missing',path.join(dir,'new.js'));
    });
    assert.throws(()=>f.engine.apply({path:'new.js',expectedSha256:'absent',content:'overwrite'},f.event),/already exists/);
    assert.equal(f.engine.effects.length,0);
  }
});

test('ambiguous, malformed and authority-path assignments fail before reserving an attempt',t=>{
  for(const mutate of [
    a=>{a.files=[{path:a.path,expectedSha256:a.expectedSha256}];},
    a=>{a.files={};delete a.path;delete a.expectedSha256;},
    a=>{a.expectedSha256='invalid';},
    a=>{a.path='.agent-team/secret';},
    a=>{a.path='../escape';},
    a=>{a.path=a.inboxPath;},
    a=>{a.files=[{path:a.path,expectedSha256:a.expectedSha256},{path:a.path,expectedSha256:a.expectedSha256}];delete a.path;delete a.expectedSha256;},
  ])assert.throws(()=>fixture(t,()=>true,({assignment})=>mutate(assignment)),/invalid assigned/);
});

test('handoff-only assignment cannot write source files',t=>{
  const f=fixture(t,()=>true,({assignment,state})=>{
    assignment.files=[];delete assignment.path;delete assignment.expectedSha256;
    state.approvedFiles.files.push({glob:assignment.inboxPath,mark:'new',roles:['herbie']});
  });
  assert.throws(()=>f.engine.apply(f.args,f.event),/outside assigned/);
  const args={path:f.assignment.inboxPath,expectedSha256:'absent',content:'{}'};
  const event={...f.event,tool_input:args};
  f.engine.apply(args,event);f.engine.acknowledge({...event,tool_response:f.ack.tool_response});
  assert.equal(f.engine.ready(),true);
  assert.equal(fs.readFileSync(path.join(f.dir,'source.js'),'utf8'),'before');
});
test('durable effect remains pending until matched native completion and preserves mode',t=>{
  const f=fixture(t); f.engine.apply(f.args,f.event);
  assert.equal(f.engine.ready(),false);
  assert.equal(fs.statSync(path.join(f.dir,'source.js')).mode&0o777,0o640);
  f.engine.acknowledge(f.ack); assert.equal(f.engine.ready(),true);
  assert.throws(()=>f.engine.apply(f.args,f.event),/replayed/);
  assert.equal(f.engine.ready(),true);
});

test('oversized UTF-8 effects are refused before policy and durable claims',t=>{
  const f=fixture(t,()=>assert.fail('oversized payload reached policy'));
  assert.throws(()=>f.engine.apply({...f.args,content:'é'.repeat(MAX_CONTENT_BYTES/2+1)},f.event),/invalid arguments/);
  assert.equal(f.engine.effects.length,0);
  assert.deepEqual(fs.readdirSync(f.engine.guard.directory),['assignment.json']);
});
test('a new effect before native completion blocks the attempt',t=>{
  const f=fixture(t); f.engine.apply(f.args,f.event);
  assert.throws(()=>f.engine.apply({...f.args,path:'inbox/backend.json',expectedSha256:'absent'},{...f.event,tool_use_id:'handoff'}),/prior native completion/);
  assert.throws(()=>f.engine.acknowledge(f.ack),/recovery/);
  assert.equal(fs.existsSync(path.join(f.dir,'inbox/backend.json')),false);
});
test('failed native completion cannot produce a ready journal',t=>{
  const f=fixture(t); f.engine.apply(f.args,f.event);
  assert.throws(()=>f.engine.acknowledge({...f.ack,tool_response:{isError:true}}),/completion/);
  assert.equal(f.engine.guard.ready(),false);
  assert.throws(()=>f.engine.ready(),/recovery/);
});
test('completion must match every applied argument and cannot add authority fields',t=>{
  for (const change of [
    args => { args.expectedSha256 = 'other-revision'; },
    args => { delete args.expectedSha256; },
    args => { args.role = 'herbie'; },
    args => { args.path = 'other.js'; },
    args => { args.content = 'different'; },
  ]) {
    const f=fixture(t); f.engine.apply(f.args,f.event);
    const ack=structuredClone(f.ack); change(ack.tool_input);
    assert.throws(()=>f.engine.acknowledge(ack),/completion/);
    assert.equal(f.engine.guard.ready(),false);
    assert.throws(()=>f.engine.ready(),/recovery/);
  }
});
test('completion permits reordered object keys with identical argument values',t=>{
  const f=fixture(t); f.engine.apply(f.args,f.event);
  f.engine.acknowledge({...f.ack,tool_input:{content:f.args.content,path:f.args.path,expectedSha256:f.args.expectedSha256}});
  assert.equal(f.engine.ready(),true);
});
test('post-policy failure preserves the physical effect and blocks further writes',t=>{
  const f=fixture(t,(_event,_args,phase)=>{if(phase==='PostToolUse')throw Error('policy refused');return true;});
  assert.throws(()=>f.engine.apply(f.args,f.event),/policy refused/);
  assert.equal(fs.readFileSync(path.join(f.dir,'source.js'),'utf8'),'after');
  assert.equal(f.engine.effects[0].completion,'failed'); assert.equal(f.engine.guard.ready(),false);
});
test('stale attempt, approval and source revisions deny before physical writes',t=>{
  for(const kind of ['attempt','approval','source','role','symlink','hardlink']) {
    const f=fixture(t);
    if(kind==='attempt'){f.state.stages.backend.spans.push({id:'backend:2'});fs.writeFileSync(f.stateFile,JSON.stringify(f.state));}
    if(kind==='approval')fs.writeFileSync(f.approvalFile,'different');
    if(kind==='source')fs.writeFileSync(path.join(f.dir,'source.js'),'changed');
    if(kind==='role'){f.state.approvedFiles.files[0].roles=['other'];fs.writeFileSync(f.stateFile,JSON.stringify(f.state));}
    if(kind==='symlink'){fs.renameSync(path.join(f.dir,'source.js'),path.join(f.dir,'target'));fs.symlinkSync('target',path.join(f.dir,'source.js'));}
    if(kind==='hardlink')fs.linkSync(path.join(f.dir,'source.js'),path.join(f.dir,'alias'));
    assert.throws(()=>f.engine.apply(f.args,f.event)); assert.equal(f.engine.effects.length,0);
  }
});
test('mutation after completion invalidates final readiness',t=>{
  const f=fixture(t); f.engine.apply(f.args,f.event); f.engine.acknowledge(f.ack);
  fs.writeFileSync(path.join(f.dir,'source.js'),'changed'); assert.equal(f.engine.ready(),false);
});
test('native identity and off-scope paths deny without effects',t=>{
  const f=fixture(t);
  assert.throws(()=>f.engine.apply(f.args,{...f.event,agent_id:'other'}),/identity/);
  for(const name of ['../escape','.git/config','other.js','inbox/../source.js'])assert.throws(()=>f.engine.apply({...f.args,path:name},f.event));
  assert.equal(f.engine.effects.length,0);
});
test('shared plan matching honors recursive globs, read-only and role restrictions',()=>{
  const state={approvedFiles:{from:'plan.md',files:[{glob:'src/**/*.js',mark:'modify',roles:['herbie']},{glob:'config?.json',mark:'read-only',roles:[]}]}};
  assert.equal(approvedFileProblem(state,'src/a.js','herbie'),null);
  assert.equal(approvedFileProblem(state,'src/nested/a.js','herbie'),null);
  assert.match(approvedFileProblem(state,'src/a.js','other'),/not to other/);
  assert.match(approvedFileProblem(state,'config1.json','herbie'),/read-only/);
  assert.match(approvedFileProblem(state,'other.js','herbie'),/not in the plan/);
});

test('silent canonical policy cannot authorize a physical write',t=>{
  const f=fixture(t,()=>undefined);
  assert.throws(()=>f.engine.apply(f.args,f.event),/explicit acknowledgement/);
  assert.equal(fs.readFileSync(path.join(f.dir,'source.js'),'utf8'),'before');
});
test('a source revision changed by policy evaluation is refused',t=>{
  let f;f=fixture(t,()=>{fs.writeFileSync(path.join(f.dir,'source.js'),'policy changed');return true;});
  assert.throws(()=>f.engine.apply(f.args,f.event),/revision changed/);
  assert.equal(f.engine.effects.length,0);
});
test('wrong native completion actor latches the pending attempt',t=>{
  const f=fixture(t);f.engine.apply(f.args,f.event);
  assert.throws(()=>f.engine.acknowledge({...f.ack,agent_id:'other'}),/identity/);
  assert.throws(()=>f.engine.acknowledge(f.ack),/recovery/);
});

for (const boundary of ['acknowledgement','readiness']) {
  for (const link of ['symlink','hardlink']) {
    test(`same-content ${link} replacement is refused at ${boundary}`,t=>{
      const f=fixture(t);f.engine.apply(f.args,f.event);
      if(boundary==='readiness')f.engine.acknowledge(f.ack);
      const file=path.join(f.dir,'source.js'),replacement=path.join(f.dir,'replacement');
      fs.renameSync(file,replacement);
      if(link==='symlink')fs.symlinkSync(replacement,file);else fs.linkSync(replacement,file);
      assert.throws(()=>boundary==='readiness'?f.engine.ready():f.engine.acknowledge(f.ack),/unsafe effect file/);
      assert.equal(f.engine.guard.ready(),false);
    });
  }
}

test('read-only scope returns the exact revision and journals metadata without source content',t=>{
  const phases=[];
  const f=fixture(t,(_event,args,phase,tool)=>{phases.push({args,phase,tool});return true;},({assignment})=>{
    assignment.readFiles=[{path:'source.js',expectedSha256:hash('before')}];
    assignment.files=[];delete assignment.path;delete assignment.expectedSha256;
  });
  const args={path:'source.js',expectedSha256:hash('before')}, event={...f.event,tool_use_id:'read',tool_input:args};
  assert.equal(f.engine.read(args,event),'before');
  assert.equal(f.engine.guard.ready(),false);
  f.engine.acknowledgeRead({...event,tool_response:{content:[{type:'text',text:'before'}]}});
  assert.equal(f.engine.guard.ready(),true);
  assert.equal(f.engine.effects.length,0);
  assert.equal(f.engine.reads[0].nativeCompletion,'acknowledged');
  assert.deepEqual(phases,[{args,phase:'PreToolUse',tool:'Read'}]);
  const journal=fs.readdirSync(f.engine.guard.directory).map(name=>fs.readFileSync(path.join(f.engine.guard.directory,name),'utf8')).join('');
  assert.equal(journal.includes('before'),false);
  assert.throws(()=>f.engine.apply(f.args,{...f.event,tool_use_id:'write'}),/outside assigned/);
  assert.throws(()=>f.engine.read(args,event),/replayed/);
});

test('read scope rejects absence, authority paths, duplicate entries and extra fields before reserving',t=>{
  for(const files of [null,{},[{path:'source.js',expectedSha256:'absent'}],[{path:'.agent-team/run.json',expectedSha256:hash('before')}],[{path:'source.js',expectedSha256:hash('before'),role:'herbie'}],[{path:'source.js',expectedSha256:hash('before')},{path:'source.js',expectedSha256:hash('before')}]]) {
    assert.throws(()=>fixture(t,()=>true,({assignment})=>{assignment.readFiles=files;}),/invalid assigned/);
  }
});

test('reads refuse unassigned paths, extra arguments, stale source, state and approval before disclosure',t=>{
  for(const kind of ['path','args','source','state','approval']){
    const f=fixture(t,()=>true,({assignment})=>{assignment.readFiles=[{path:'source.js',expectedSha256:hash('before')}];});
    const args={path:'source.js',expectedSha256:hash('before')};
    if(kind==='path')args.path='outside.js';
    if(kind==='args')args.role='herbie';
    if(kind==='source')fs.writeFileSync(path.join(f.dir,'source.js'),'changed');
    if(kind==='state'){f.state.stages.backend.status='done';fs.writeFileSync(f.stateFile,JSON.stringify(f.state));}
    if(kind==='approval')fs.writeFileSync(f.approvalFile,'changed');
    assert.throws(()=>f.engine.read(args,{...f.event,tool_input:args}));
    assert.equal(f.engine.reads.length,0);
    assert.deepEqual(fs.readdirSync(f.engine.guard.directory),['assignment.json']);
  }
});

test('read policy refusal and missing explicit acknowledgement disclose no content or journal claim',t=>{
  for(const response of [false,undefined]){
    const f=fixture(t,()=>response,({assignment})=>{assignment.readFiles=[{path:'source.js',expectedSha256:hash('before')}];});
    assert.throws(()=>f.engine.read({path:'source.js',expectedSha256:hash('before')},f.event),/acknowledgement/);
    assert.equal(f.engine.reads.length,0);
    assert.deepEqual(fs.readdirSync(f.engine.guard.directory),['assignment.json']);
  }
});

test('read scope refuses symlinks, hardlinks, directories, oversized files and invalid UTF-8',t=>{
  for(const kind of ['symlink','hardlink','directory','oversize','encoding']){
    const f=fixture(t,()=>true,({dir,assignment})=>{
      assignment.readFiles=[{path:'source.js',expectedSha256:hash('before')}];
      const file=path.join(dir,'source.js');
      if(kind==='symlink'){fs.renameSync(file,path.join(dir,'target'));fs.symlinkSync('target',file);}
      if(kind==='hardlink')fs.linkSync(file,path.join(dir,'alias'));
      if(kind==='directory'){fs.unlinkSync(file);fs.mkdirSync(file);}
      if(kind==='oversize')fs.writeFileSync(file,'x'.repeat(MAX_CONTENT_BYTES+1));
      if(kind==='encoding'){const bytes=Buffer.from([0xff]);fs.writeFileSync(file,bytes);assignment.readFiles[0].expectedSha256=hash(bytes);}
    });
    assert.throws(()=>f.engine.read({path:'source.js',expectedSha256:f.assignment.readFiles[0].expectedSha256},f.event));
    assert.equal(f.engine.reads.length,0);
  }
});

test('native read completion mismatch or post-read source change blocks the attempt',t=>{
  for(const kind of ['content','arguments','actor','revision','error']){
    const f=fixture(t,()=>true,({assignment})=>{assignment.readFiles=[{path:'source.js',expectedSha256:hash('before')}];});
    const args={path:'source.js',expectedSha256:hash('before')},event={...f.event,tool_input:args};
    f.engine.read(args,event);
    const ack={...event,tool_response:{content:[{type:'text',text:'before'}]}};
    if(kind==='content')ack.tool_response.content[0].text='different';
    if(kind==='arguments')ack.tool_input={...args,path:'other.js'};
    if(kind==='actor')ack.agent_id='other';
    if(kind==='revision')fs.writeFileSync(path.join(f.dir,'source.js'),'changed');
    if(kind==='error')ack.tool_response.isError=true;
    assert.throws(()=>f.engine.acknowledgeRead(ack));
    assert.equal(f.engine.guard.ready(),false);
    assert.throws(()=>f.engine.apply(f.args,{...f.event,tool_use_id:'later'}),/prior native completion|recovery/);
  }
});

test('UTF-8 BOM survives controlled read and native acknowledgement unchanged',t=>{
  const content='\ufeffbefore';
  const f=fixture(t,()=>true,({dir,assignment})=>{
    fs.writeFileSync(path.join(dir,'source.js'),content);
    assignment.readFiles=[{path:'source.js',expectedSha256:hash(content)}];
  });
  const args={path:'source.js',expectedSha256:hash(content)},event={...f.event,tool_input:args};
  assert.equal(f.engine.read(args,event),content);
  f.engine.acknowledgeRead({...event,tool_response:{content:[{type:'text',text:content}]}});
  assert.equal(f.engine.guard.ready(),true);
});

const testJob={id:'qa',command:['node','source.js'],image:'sha256:'+'a'.repeat(64),timeoutMs:1000,maxOutputBytes:4096};
function jobFixture(t,{canonical=()=>true,execute,configure=()=>{}}={}) {
  let calls=0;
  const runtime={execute:execute??(async options=>{
    calls++;
    return {passed:true,code:0,signal:null,failure:null,cleanupVerified:true,assignmentCurrent:true,
      output:'test output',image:options.image,command:options.command,
      manifest:options.snapshot.map(({path,sha256})=>({path,sha256}))};
  })};
  const f=fixture(t,canonical,info=>{
    info.assignment.testJobs=[structuredClone(testJob)];
    info.assignment.readFiles=[{path:'source.js',expectedSha256:hash('before')}];
    info.assignment.files=[];delete info.assignment.path;delete info.assignment.expectedSha256;
    info.state.approvedFiles.files.push({glob:info.assignment.inboxPath,mark:'new',roles:['herbie']});
    configure(info);
  },runtime);
  const args={path:f.assignment.inboxPath,expectedSha256:'absent',content:'{}'};
  const event={...f.event,tool_use_id:'handoff',tool_input:args};
  f.engine.apply(args,event);f.engine.acknowledge({...event,tool_response:f.ack.tool_response});
  const request={job:'qa'},testEvent={...f.event,tool_use_id:'test-1',tool_input:request};
  return {...f,request,testEvent,calls:()=>calls,ackTest:(text,event=testEvent)=>f.engine.acknowledgeTest({...event,tool_response:{content:[{type:'text',text}]}})};
}
test('required test job blocks stage readiness until exact native result acknowledgement',async t=>{
  const f=jobFixture(t);assert.equal(f.engine.ready(),false);
  const result=await f.engine.test(f.request,f.testEvent);
  assert.equal(f.calls(),1);assert.equal(f.engine.ready(),false);
  f.ackTest(result);assert.equal(f.engine.ready(),true);
  const journal=fs.readdirSync(f.engine.guard.directory).filter(p=>p.endsWith('.done.json')).map(p=>fs.readFileSync(path.join(f.engine.guard.directory,p),'utf8')).join('');
  assert.equal(journal.includes('test output'),false);assert.ok(journal.includes('resultSha256'));
  await assert.rejects(f.engine.test(f.request,f.testEvent),/replayed/);
});
test('test jobs use acknowledged edited and newly created revisions and invalidate after another edit',async t=>{
  let observed;
  const f=jobFixture(t,{configure:({assignment,state})=>{
    assignment.files=[{path:'source.js',expectedSha256:hash('before')},{path:'new.js',expectedSha256:'absent'}];
    state.approvedFiles.files.push({glob:'new.js',mark:'new',roles:['herbie']});
  },execute:async options=>{
    observed=options.snapshot;
    return {passed:true,code:0,signal:null,failure:null,cleanupVerified:true,assignmentCurrent:true,output:'',image:options.image,command:options.command,manifest:options.snapshot.map(({path,sha256})=>({path,sha256}))};
  }});
  const write=(id,args,ack=true)=>{const event={...f.event,tool_use_id:id,tool_input:args};f.engine.apply(args,event);if(ack)f.engine.acknowledge({...event,tool_response:f.ack.tool_response});return event;};
  write('edit',f.args);const pending=write('create',{path:'new.js',expectedSha256:'absent',content:'new source'},false);
  await assert.rejects(f.engine.test(f.request,f.testEvent),/prior native completion/);
  f.engine.acknowledge({...pending,tool_response:f.ack.tool_response});
  f.ackTest(await f.engine.test(f.request,f.testEvent));
  assert.deepEqual(observed.map(({path,sha256})=>({path,sha256})),[{path:'source.js',sha256:hash('after')},{path:'new.js',sha256:hash('new source')}]);
  assert.equal(observed.some(row=>row.path===f.assignment.inboxPath),false);assert.equal(f.engine.ready(),true);
  write('edit-again',{...f.args,expectedSha256:hash('after'),content:'later'});
  assert.equal(f.engine.ready(),false);
});
test('test job arguments cannot select commands, images, authority or another child',async t=>{
  const f=jobFixture(t);
  for(const args of [{job:'missing'},{job:'qa',command:['sh']},{job:'qa',image:'evil'},{job:'qa',dockerSocket:'/host'}])await assert.rejects(f.engine.test(args,f.testEvent),/outside assigned/);
  await assert.rejects(f.engine.test(f.request,{...f.testEvent,agent_id:'other'}),/native identity/);
  assert.equal(f.calls(),0);
});
test('test policy refusal and stale snapshot never execute project code',async t=>{
  const f=jobFixture(t,{canonical:(_event,_args,_phase,tool)=>tool!=='Bash'});
  await assert.rejects(f.engine.test(f.request,f.testEvent),/policy acknowledgement/);assert.equal(f.calls(),0);
  const g=jobFixture(t);fs.writeFileSync(path.join(g.dir,'source.js'),'changed');
  await assert.rejects(g.engine.test(g.request,g.testEvent),/stale/);assert.equal(g.calls(),0);
});
test('test completion rejects substituted response, source, arguments or native actor',async t=>{
  for(const kind of ['response','source','args','actor']){
    const f=jobFixture(t),response=await f.engine.test(f.request,f.testEvent);
    const event=structuredClone(f.testEvent);
    if(kind==='source')fs.writeFileSync(path.join(f.dir,'source.js'),'changed');
    if(kind==='args')event.tool_input={job:'other'};
    if(kind==='actor')event.agent_id='other';
    assert.throws(()=>f.ackTest(kind==='response'?'forged':response,event));
    assert.throws(()=>f.engine.ready(),/recovery/);
  }
});
test('failed test stays non-ready after acknowledgement and allows a new-call retry',async t=>{
  let success=false;
  const f=jobFixture(t,{execute:async options=>({passed:success,code:success?0:1,signal:null,failure:null,cleanupVerified:true,assignmentCurrent:true,output:'',image:options.image,command:options.command,manifest:options.snapshot.map(({path,sha256})=>({path,sha256}))})});
  f.ackTest(await f.engine.test(f.request,f.testEvent));assert.equal(f.engine.ready(),false);
  success=true;const event={...f.testEvent,tool_use_id:'test-2'};
  f.ackTest(await f.engine.test(f.request,event),event);assert.equal(f.engine.ready(),true);
  fs.writeFileSync(path.join(f.dir,'source.js'),'changed');assert.throws(()=>f.engine.ready(),/stale/);
});
test('executor failure and post-policy failure leave durable unresolved test claims',async t=>{
  for(const kind of ['executor','post']){
    const f=jobFixture(t,{...(kind==='executor'?{execute:async()=>{throw Error('executor stopped');}}:{canonical:(_event,_args,phase,tool)=>!(phase==='PostToolUse'&&tool==='Bash')})});
    await assert.rejects(f.engine.test(f.request,f.testEvent));
    assert.equal(f.engine.guard.ready(),false);assert.throws(()=>f.engine.ready(),/recovery/);
    assert.ok(fs.existsSync(path.join(f.engine.guard.directory,'blocked.json')));
  }
});
test('malformed protected test assignments refuse before opening attempt journal',t=>{
  for(const jobs of [null,[{...testJob,command:['--help']}],[{...testJob,image:'latest'}],[testJob,testJob],[{...testJob,dockerSocket:'/host'}]]){
    assert.throws(()=>fixture(t,()=>true,({assignment})=>{assignment.testJobs=jobs;}),/assigned test/);
  }
});

test('unverified workload cleanup cannot be settled or hidden by a passing retry',async t=>{
  for(const patch of [{cleanupVerified:false},{assignmentCurrent:false},{passed:true,code:1},{passed:false,code:0}]){
    let calls=0;
    const f=jobFixture(t,{execute:async options=>{
      calls++;
      return {passed:true,code:0,signal:null,failure:null,cleanupVerified:true,assignmentCurrent:true,output:'',
        image:options.image,command:options.command,manifest:options.snapshot.map(({path,sha256})=>({path,sha256})),...patch};
    }});
    await assert.rejects(f.engine.test(f.request,f.testEvent),/unresolved/);
    assert.throws(()=>f.ackTest('{}'),/recovery/);
    await assert.rejects(f.engine.test(f.request,{...f.testEvent,tool_use_id:'retry'}),/recovery/);
    assert.equal(calls,1);assert.equal(f.engine.guard.ready(),false);
  }
});
