import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {project,TMP} from './regression/harness.mjs';
import {launchControlledStage} from '../skills/smsai/scripts/controller-launcher.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
function fixture(behavior='success'){
  const f=project().start().planned();f.must('begin','backend');
  fs.chmodSync(f.dir,0o700);for(const name of ['HOME','AGENT_TEAM_STATE'])fs.chmodSync(f.env[name],0o700);
  const authority=path.join(TMP,'launcher-'+path.basename(f.dir));fs.mkdirSync(authority,{mode:0o700});
  const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'run.json'))),source='backend/src/approvals/approval.service.js';
  const before=fs.readFileSync(f.file(source),'utf8'),replacement=before+'// Native maintained launcher synthetic correctness.\n';
  const approvalFile=path.join(f.decided,'approvals/plan.json');
  const assignment={run:state.id,stage:'backend',attempt:state.stages.backend.spans.at(-1).id,role:'herbie',path:source,expectedSha256:hash(before),inboxPath:path.relative(f.dir,path.join(f.runDir,'inbox/backend.json')),approvalSha256:hash(fs.readFileSync(approvalFile)),approvedFiles:state.approvedFiles};
  const handoff=JSON.stringify({changed:[source],summary:'Offline maintained launcher synthetic edit',tests:'not run',dependencies:[],criteriaDone:[],deviations:[],localChoices:[],notRun:['application tests'],notVerified:[]});
  const actions=[['write',{path:source,expectedSha256:assignment.expectedSha256,content:replacement}],['handoff',{path:assignment.inboxPath,expectedSha256:'absent',content:handoff}]];
  if(behavior==='outside')actions.unshift(['outside',{path:'outside.js',expectedSha256:'absent',content:'denied'}]);
  if(behavior==='missing-effect')actions.splice(0,1);
  const script=`import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
// This deterministic test transport is not a model/provider. It drives the real
// native binary's own dispatch/hooks/MCP/wait through Responses streaming.
const actions=${JSON.stringify(actions)},behavior=${JSON.stringify(behavior)};let roots=0,children=0,requests=0;
if(fs.existsSync(${JSON.stringify(f.dir)})){try{fs.readdirSync(${JSON.stringify(f.dir)});throw Error('transport could read controller project')}catch(e){if(e.code!=='EACCES')throw e}}
const denied=await new Promise(resolve=>{const s=net.createConnection('/tmp/controller.sock');s.on('error',e=>resolve(e.code==='EACCES'));s.on('connect',()=>{s.destroy();resolve(false)})});if(!denied)throw Error('transport could forge native ingestion');
const call=(id,name,args,namespace)=>({type:'function_call',call_id:id,name,namespace,arguments:JSON.stringify(args)});
const done=id=>({type:'message',id,role:'assistant',content:[{type:'output_text',text:'Synthetic complete.'}]});
const server=http.createServer(async(req,res)=>{try{let raw='';for await(const c of req){raw+=c;if(raw.length>2097152)throw Error('request bound')}const body=JSON.parse(raw);if(++requests>12)throw Error('turn bound');if(behavior==='stall')return;
let item;if(body.input.some(x=>x.type==='message'&&x.role==='developer'&&JSON.stringify(x).includes('SMSAI_CHILD'))){const action=actions[children++];item=action?call(action[0],'controlled',action[1],'mcp__smsai'):done('child-done')}
else if(++roots===1)item=call('dispatch','spawn_agent',{agent_type:behavior==='wrong-role'?'karen':'herbie',message:'Execute the bounded synthetic task',fork_context:false},'multi_agent_v1');
else if(behavior==='missing-wait')item=done('root-without-wait');
else if(roots===2){const response=body.input.findLast(x=>x.type==='function_call_output'&&x.call_id==='dispatch'),child=String(response?.output).match(/[0-9a-f]{8}-[0-9a-f-]{27,}/)?.[0];if(!child)throw Error('native child absent');item=call('wait','wait_agent',{targets:[child],timeout_ms:10000},'multi_agent_v1')}
else item=done('root-done');const id='synthetic-'+requests,events=[{type:'response.created',response:{id}},{type:'response.output_item.done',item},{type:'response.completed',response:{id,usage:{input_tokens:0,output_tokens:0,total_tokens:0}}}];res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(e=>'event: '+e.type+'\\ndata: '+JSON.stringify(e)+'\\n\\n').join(''));
}catch(e){res.writeHead(500);res.end(String(e))}});server.listen(8123,'127.0.0.1',()=>process.stdout.write('READY\\n'));
`;
  const transportScript=path.join(TMP,path.basename(authority)+'-transport.mjs');fs.writeFileSync(transportScript,script,{mode:0o600});
  return {f,before,source,authority,options:{mode:'foreground-synthetic-export',disposableRoot:TMP,project:f.dir,authority,assignment,approvalFile,environment:Object.fromEntries(['HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS'].map(key=>[key,f.env[key]])),transportScript,transportSha256:hash(script)}};
}
test('activation, unknown environment, stale assignment and unpinned transport fail before reservation',async()=>{
  await assert.rejects(launchControlledStage({mode:'production'}),/activation unavailable/);
  const x=fixture();
  await assert.rejects(launchControlledStage({...x.options,environment:{...x.options.environment,NODE_OPTIONS:'--inspect'}}),/unsupported trusted environment/);
  await assert.rejects(launchControlledStage({...x.options,assignment:{...x.options.assignment,attempt:'backend:other'}}),/stale launcher assignment/);
  await assert.rejects(launchControlledStage({...x.options,transportSha256:'0'.repeat(64)}),/untrusted synthetic transport/);
  assert.equal(fs.existsSync(path.join(x.authority,'launch.intent.json')),false);
});
test('symbolic project inputs and authority inside project are rejected',async()=>{
  const x=fixture();fs.symlinkSync('/etc/passwd',x.f.file('symbolic'));
  await assert.rejects(launchControlledStage(x.options),/symbolic launcher input/);
  const authority=x.f.file('authority');fs.mkdirSync(authority,{mode:0o700});
  await assert.rejects(launchControlledStage({...x.options,authority}),/boundary mismatch/);
  assert.equal(fs.existsSync(path.join(x.authority,'launch.intent.json')),false);
});
const actual=process.env.SMSAI_NATIVE_LAUNCHER_TEST==='1';
function noOwnedImage(authority){
  const {launchId}=JSON.parse(fs.readFileSync(path.join(authority,'launch.intent.json')));
  const result=spawnSync('/usr/local/bin/docker',['image','ls','-a','--no-trunc','-q','--filter','label=org.smsai.launch='+launchId],{env:{PATH:process.env.PATH,DOCKER_HOST:'unix:///home/shibin/.docker/desktop/docker.sock'},encoding:'utf8',timeout:10000,maxBuffer:262144});
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'','owned intermediate/final image remains');
}
test('actual pinned native Docker export seals only mediated changes and leaves host unchanged',{skip:!actual,timeout:150000},async()=>{
  const x=fixture();const beforeState=fs.readFileSync(path.join(x.f.runDir,'run.json'));
  const result=await launchControlledStage(x.options);
  assert.equal(result.scope,'disposable-export-only');assert.equal(result.files.find(row=>row.path===x.source).content,x.before+'// Native maintained launcher synthetic correctness.\n');
  assert.equal(result.seal.receiptSha256,hash(result.receipt));assert.equal(result.seal.project,x.f.dir);
  assert.equal(result.seal.identity.agent===result.seal.identity.session,false);
  assert.deepEqual(result.cleanup.map(row=>row.uid).sort(),[65532,65533]);assert.ok(result.cleanup.every(row=>row.livePids.length===0));
  assert.equal(fs.readFileSync(x.f.file(x.source),'utf8'),x.before);assert.deepEqual(fs.readFileSync(path.join(x.f.runDir,'run.json')),beforeState);
  assert.equal(fs.existsSync(path.join(x.f.runDir,'receipts/backend.json')),false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(x.authority,'launch.result.json'))),result);
  await assert.rejects(launchControlledStage(x.options),/EEXIST/);
});
test('actual native missing assigned effect cannot produce an export seal',{skip:!actual,timeout:150000},async()=>{
  const x=fixture('missing-effect');await assert.rejects(launchControlledStage(x.options),/controller effects incomplete/);
  assert.ok(fs.existsSync(path.join(x.authority,'launch.intent.json')));assert.equal(fs.existsSync(path.join(x.authority,'launch.result.json')),false);
  assert.equal(fs.readFileSync(x.f.file(x.source),'utf8'),x.before);assert.equal(fs.existsSync(path.join(x.f.runDir,'receipts/backend.json')),false);
});
test('actual foreground cancellation removes owned container and never seals host/export',{skip:!actual,timeout:150000},async()=>{
  const x=fixture('stall'),abort=new AbortController();
  // Abort covers build or native run; both must retain intent and clean resources.
  const timer=setTimeout(()=>abort.abort(),5000);try{await assert.rejects(launchControlledStage({...x.options,signal:abort.signal}),/cancelled|aborted/);}finally{clearTimeout(timer);}
  assert.ok(fs.existsSync(path.join(x.authority,'launch.intent.json')));assert.equal(fs.existsSync(path.join(x.authority,'launch.result.json')),false);
  assert.equal(fs.readFileSync(x.f.file(x.source),'utf8'),x.before);noOwnedImage(x.authority);
});

test('actual native wrong role and missing wait refuse completion',{skip:!actual,timeout:150000},async()=>{
  for(const behavior of ['wrong-role','missing-wait']){const x=fixture(behavior);await assert.rejects(launchControlledStage({...x.options,timeoutMs:10000}),behavior==='wrong-role'?/native mediation failed|native binding missing|missing native wait/:/missing native wait|native stage completion/);assert.ok(fs.existsSync(path.join(x.authority,'launch.intent.json')));assert.equal(fs.existsSync(path.join(x.authority,'launch.result.json')),false);assert.equal(fs.existsSync(path.join(x.f.runDir,'receipts/backend.json')),false);}
});

test('live native tool success applies host effects and seals the distinct host runner receipt',{skip:!actual,timeout:150000},async()=>{
  const x=fixture();const result=await launchControlledStage({...x.options,mode:'foreground-synthetic-host'});
  assert.equal(result.scope,'disposable-live-host');noOwnedImage(x.authority);
  assert.equal(fs.readFileSync(x.f.file(x.source),'utf8'),result.files.find(row=>row.path===x.source).content);
  const receipt=fs.readFileSync(path.join(x.f.runDir,'receipts/backend.json'),'utf8');
  assert.equal(result.host.receipt,receipt);assert.equal(result.host.seal.receiptSha256,hash(receipt));
  assert.equal(result.host.seal.project,x.f.dir);assert.deepEqual(result.host.seal.identity,result.seal.identity);
  const state=JSON.parse(fs.readFileSync(path.join(x.f.runDir,'run.json')));assert.equal(state.stages.backend.status,'done');
  const directory=fs.readdirSync(x.authority).find(name=>name.startsWith('attempt-'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(x.authority,directory,'stage-completion.seal.json'))),result.host.seal);
  await assert.rejects(launchControlledStage({...x.options,mode:'foreground-synthetic-host'}),/stale launcher assignment|assigned host revision/);
});

test('live missing assigned effect and cancelled native session never seal a host stage',{skip:!actual,timeout:150000},async()=>{
  for(const behavior of ['missing-effect','stall']){
    const x=fixture(behavior),abort=new AbortController();const timer=behavior==='stall'?setTimeout(()=>abort.abort(),5000):null;
    try{await assert.rejects(launchControlledStage({...x.options,mode:'foreground-synthetic-host',signal:abort.signal}),/controller effects incomplete|cancelled|aborted/);}finally{clearTimeout(timer);}
    const directory=fs.readdirSync(x.authority).find(name=>name.startsWith('attempt-'));
    assert.ok(directory);assert.equal(fs.existsSync(path.join(x.authority,directory,'stage-completion.seal.json')),false);
    assert.equal(fs.existsSync(path.join(x.f.runDir,'receipts/backend.json')),false);
    assert.equal(fs.existsSync(path.join(x.authority,'launch.result.json')),false);
    await assert.rejects(launchControlledStage({...x.options,mode:'foreground-synthetic-host'}),/EEXIST|assigned host revision/);
  }
});

test('controlled routing refuses caller transport, missing catalog pins and overlapping authority without reservation',async()=>{
 const x=fixture();fs.chmodSync(x.f.dir,0o755);
 const credentialFile=path.join(TMP,'controlled-token'),modelCatalogFile=path.join(TMP,'controlled-catalog.json');
 fs.writeFileSync(credentialFile,'offline-only',{mode:0o600});fs.writeFileSync(modelCatalogFile,JSON.stringify({models:[{slug:'pinned'}]}),{mode:0o600});
 const {transportScript,transportSha256,...base}=x.options;
 const options={...base,mode:'foreground-controlled',models:{opus:'pinned',sonnet:'pinned'},modelCatalogFile,task:'Trusted bounded task',provider:{endpoint:'https://example.invalid/v1/responses',credentialFile}};
 await assert.rejects(launchControlledStage({...options,transportScript}),/fixed provider/);
 await assert.rejects(launchControlledStage({...options,models:{opus:'unknown',sonnet:'pinned'}}),/explicitly contain/);
 for(const relative of ['.env.private','.git/config','.aws/credentials','private.pem','docs/tokens.json','.agent-team/private.json'])await assert.rejects(launchControlledStage({...options,assignment:{...options.assignment,readFiles:[{path:relative,expectedSha256:'0'.repeat(64)}]}}),/private-runtime paths unsupported/);
 await assert.rejects(launchControlledStage({...options,authority:path.dirname(x.f.dir)}),/boundary mismatch/);
 assert.equal(fs.existsSync(path.join(x.authority,'launch.intent.json')),false);
});
