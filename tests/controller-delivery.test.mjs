import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {openAttempt} from '../skills/smsai/scripts/controller-attempt.mjs';
import {verifyControlledDelivery} from '../skills/smsai/scripts/controller-delivery.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const config=JSON.parse(fs.readFileSync(new URL('../skills/smsai/scripts/run-config.json',import.meta.url)));
const put=(file,value,mode=0o600)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value)+'\n',{mode});};
// Synthetic protected-record unit fixture, not native execution attestation or
// full delivery QA. The actual openAttempt primitive owns assignment/call files;
// intent/seal/receipts below model trusted stage-writer output explicitly.
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'smsai-delivery-unit-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,'project'),authority=path.join(root,'authority');
  fs.mkdirSync(project);fs.mkdirSync(authority,{mode:0o700});
  const run='delivery-unit',runDir=path.join(project,'.agent-team','runs',config.pack,run);
  const approvalFile=path.join(root,'plan.json');put(approvalFile,{approved:true});
  const nativeHost='codex';
  const state={id:run,status:'active',nativeHost,approvedFiles:{paths:['src/app.js','tests/app.test.js']},stages:{}};
  const identities={},records={};
  put(path.join(path.dirname(runDir),'ACTIVE'),run);
  put(path.join(project,'src/app.js'),'final application\n',0o644);
  put(path.join(project,'tests/app.test.js'),'final QA test\n',0o644);
  const current=file=>{const st=fs.statSync(path.join(project,file));return (st.mode&0o777).toString(8)+':'+hash(fs.readFileSync(path.join(project,file)));};
  const source='src/app.js',qaFile='tests/app.test.js';
  for(const stage of config.stages.filter(row=>['backend','security-review','qa'].includes(row.id))){
    const attempt=stage.id+':1',identity={session:'fixture-root',agent:'fixture-'+stage.id};identities[stage.id]=identity;
    state.stages[stage.id]={status:'done',spans:[{id:attempt,outcome:'completed'}],...(stage.verdict?{verdict:'pass'}:{})};
    const inboxPath=path.relative(project,path.join(runDir,'inbox',stage.id+'.json'));
    const assignment={run,stage:stage.id,attempt,role:stage.role,inboxPath,approvalSha256:hash(fs.readFileSync(approvalFile)),approvedFiles:state.approvedFiles};
    const guard=openAttempt(authority,assignment);
    const changed=stage.id==='backend'?[source]:stage.id==='qa'?[qaFile]:[];
    const historical=stage.id==='backend'?'644:'+hash('historical application\n'):current(source);
    const handoff=JSON.stringify({changed,verdict:'pass',fixture:true}),handoffSha256=hash(handoff);
    put(path.join(runDir,'inbox',stage.id+'.json'),handoff);put(path.join(runDir,'handoffs',stage.writes+'.json'),handoff);
    const reviewedFiles={[source]:historical,[qaFile]:current(qaFile)};
    const receipt={stage:stage.id,role:stage.role,attemptId:attempt,changed,reviewedFiles,handoff:handoffSha256,...(stage.verdict?{verdict:'pass'}:{})};
    const receiptFile=path.join(runDir,'receipts',stage.id+'.json');put(receiptFile,receipt);
    const revisions=[{path:inboxPath,sha256:handoffSha256,mode:0o600},...changed.map(file=>({path:file,sha256:reviewedFiles[file].split(':')[1],mode:0o644}))];
    guard.claim('fixture-call',{agent:identity.agent,path:inboxPath});guard.settle('fixture-call',{agent:identity.agent,path:inboxPath});
    const intent={version:1,assignmentSha256:hash(JSON.stringify(assignment)),run,stage:stage.id,attempt,role:stage.role,identity,approvalSha256:assignment.approvalSha256,revisions};
    const seal={...intent,project,receiptSha256:hash(fs.readFileSync(receiptFile)),stateSha256:hash('historical stage state'),handoffSha256};
    const intentFile=path.join(guard.directory,'stage-completion.intent.json'),sealFile=path.join(guard.directory,'stage-completion.seal.json');
    put(intentFile,intent);put(sealFile,seal);
    records[stage.id]={guard,receipt,receiptFile,intent,seal,intentFile,sealFile};
  }
  const stateFile=path.join(runDir,'run.json');put(stateFile,state);
  const options={project,authority,run,approvalFile,identities,nativeHost};
  return {options,state,stateFile,runDir,source,qaFile,records,current,verify:()=>verifyControlledDelivery(options)};
}

test('historical lineage permits later reviewed revisions and returns deterministic content evidence',t=>{
  const x=fixture(t),first=x.verify();
  assert.deepEqual(first.contributingStages,['backend','qa']);assert.deepEqual(first.stages.map(row=>row.stage),['backend','security-review','qa']);
  assert.deepEqual(first.reviews.security.revisions,[{path:x.source,revision:x.current(x.source)}]);
  assert.equal(first.reviews.qa.revisions.length,2);assert.deepEqual(x.verify(),first);
  const {stateSha256,evidenceSha256,...content}=first;assert.equal(evidenceSha256,hash(JSON.stringify(content)));
  x.state.commitIntent={fixture:true};put(x.stateFile,x.state);
  const later=x.verify();assert.notEqual(later.stateSha256,stateSha256);assert.equal(later.evidenceSha256,evidenceSha256);
});

test('missing seal, unresolved intent and blocked or unsettled calls fail closed',t=>{
  for(const mode of ['seal','intent','blocked','unsettled']){
    const x=fixture(t),r=x.records.backend;
    if(mode==='seal')fs.unlinkSync(r.sealFile);
    if(mode==='intent')fs.unlinkSync(r.intentFile);
    if(mode==='blocked')r.guard.block('fixture interruption');
    if(mode==='unsettled')r.guard.claim('unfinished',{agent:'fixture-backend'});
    assert.throws(x.verify,/ENOENT|blocked|unresolved/);
  }
});

test('stale ACTIVE, latest attempt, verdict, approval, host and receipt are refused',t=>{
  for(const mode of ['active','attempt','verdict','approval','host','receipt']){
    const x=fixture(t);
    if(mode==='active')put(path.join(path.dirname(x.runDir),'ACTIVE'),'other');
    if(mode==='attempt')x.state.stages.backend.spans.push({id:'backend:2',outcome:'completed'});
    if(mode==='verdict')x.state.stages.qa.verdict='fail';
    if(mode==='approval')fs.appendFileSync(x.options.approvalFile,' ');
    if(mode==='host')x.state.nativeHost={host:'substitute'};
    if(mode==='receipt')fs.appendFileSync(x.records.backend.receiptFile,' ');
    put(x.stateFile,x.state);assert.throws(x.verify,/stale|unfinished|ENOENT/);
  }
});

test('post-QA content and mode edits are refused; current QA cannot cover stale security',t=>{
  for(const mode of ['source','mode','security']){
    const x=fixture(t);
    if(mode==='source')fs.appendFileSync(path.join(x.options.project,x.source),'unreviewed');
    if(mode==='mode')fs.chmodSync(path.join(x.options.project,x.qaFile),0o755);
    if(mode==='security'){
      const r=x.records['security-review'];r.receipt.reviewedFiles[x.source]='644:'+hash('old');put(r.receiptFile,r.receipt);
      r.seal.receiptSha256=hash(fs.readFileSync(r.receiptFile));put(r.sealFile,r.seal);
    }
    assert.throws(x.verify,/after QA|after security/);
  }
});

test('substituted native identity, historical revision and handoff fail closed',t=>{
  for(const mode of ['identity','lineage','handoff','call']){
    const x=fixture(t),r=x.records.backend;
    if(mode==='identity'){
      r.intent.identity={session:'substitute',agent:'substitute'};r.seal.identity=r.intent.identity;put(r.intentFile,r.intent);put(r.sealFile,r.seal);
    }
    if(mode==='lineage'){
      r.intent.revisions[1].sha256=hash('substitute');r.seal.revisions=r.intent.revisions;put(r.intentFile,r.intent);put(r.sealFile,r.seal);
    }
    if(mode==='handoff')fs.appendFileSync(path.join(x.runDir,'handoffs','backend.json'),' ');
    if(mode==='call'){
      const file=path.join(r.guard.directory,hash('fixture-call')+'.done.json');const done=JSON.parse(fs.readFileSync(file));done.effect.agent='substitute';put(file,done);
    }
    assert.throws(x.verify,/binding|lineage|handoff|identity/);
  }
});

test('unsealed preapproval contributor is rejected without a bootstrap exception',t=>{
  const x=fixture(t);x.state.stages['test-plan']={status:'done',spans:[{id:'test-plan:1',outcome:'completed'}]};
  put(x.stateFile,x.state);put(path.join(x.runDir,'receipts','test-plan.json'),{stage:'test-plan',role:'karen',attemptId:'test-plan:1',changed:['docs/test/plan.md']});
  assert.throws(x.verify,/ENOENT/);
});

test('hardlinked, symlinked or public authority evidence is rejected',t=>{
  for(const mode of ['link','symlink','public']){
    const x=fixture(t),r=x.records.backend;
    if(mode==='link')fs.linkSync(r.sealFile,path.join(x.options.authority,'linked-seal'));
    if(mode==='symlink'){fs.renameSync(r.sealFile,r.sealFile+'.original');fs.symlinkSync(r.sealFile+'.original',r.sealFile);}
    if(mode==='public')fs.chmodSync(r.sealFile,0o644);
    assert.throws(x.verify,/unsafe|ELOOP/);
  }
});

test('missing trusted host/identity and hidden or unsealed contributing revisions are refused',t=>{
  for(const mode of ['host','unsupported','identity','hidden','scope']){
    const x=fixture(t),r=x.records.backend;
    if(mode==='host')delete x.options.nativeHost;
    if(mode==='unsupported')x.options.nativeHost='other';
    if(mode==='identity')delete x.options.identities.backend;
    if(mode==='hidden'){delete x.state.stages.backend;put(x.stateFile,x.state);}
    if(mode==='scope'){
      r.receipt.changed.push('src/unsealed.js');put(r.receiptFile,r.receipt);
      r.seal.receiptSha256=hash(fs.readFileSync(r.receiptFile));put(r.sealFile,r.seal);
    }
    assert.throws(x.verify,/binding|identity|missing delivery stage|unsealed/);
  }
});

// Constructed protected-record fixture exercises the explicit bootstrap contract;
// native execution is tested separately by the launcher suite.
function withBootstrap(t){
  const x=fixture(t),file='docs/test/plan.md';put(path.join(x.options.project,file),'approved planning content\n',0o644);
  const stage=config.stages.find(stage=>stage.id==='test-plan'),attempt='test-plan:1',identity={session:'fixture-root',agent:'fixture-test-plan'};
  x.options.identities['test-plan']=identity;x.state.stages['test-plan']={status:'done',spans:[{id:attempt,outcome:'completed'}]};
  const inboxPath=path.relative(x.options.project,path.join(x.runDir,'inbox','test-plan.json'));
  const assignment={bootstrap:true,run:x.options.run,stage:'test-plan',attempt,role:stage.role,files:[{path:file,expectedSha256:'absent'}],inboxPath};
  const guard=openAttempt(x.options.authority,assignment),handoff=JSON.stringify({changed:[file]}),handoffSha256=hash(handoff);
  put(path.join(x.runDir,'inbox','test-plan.json'),handoff);put(path.join(x.runDir,'handoffs',stage.writes+'.json'),handoff);
  const receipt={stage:'test-plan',role:stage.role,attemptId:attempt,changed:[file],reviewedFiles:{[file]:x.current(file)},handoff:handoffSha256};
  const receiptFile=path.join(x.runDir,'receipts','test-plan.json');put(receiptFile,receipt);
  guard.claim('bootstrap-call',{agent:identity.agent,path:inboxPath});guard.settle('bootstrap-call',{agent:identity.agent,path:inboxPath});
  const intent={version:1,assignmentSha256:hash(JSON.stringify(assignment)),run:x.options.run,stage:'test-plan',attempt,role:stage.role,identity,bootstrap:true,approvalSha256:null,revisions:[{path:file,mode:0o644,sha256:x.current(file).split(':')[1]},{path:inboxPath,mode:0o600,sha256:handoffSha256}]};
  const seal={...intent,project:x.options.project,receiptSha256:hash(fs.readFileSync(receiptFile)),stateSha256:hash('preapproval state'),handoffSha256};
  const sealFile=path.join(guard.directory,'stage-completion.seal.json');put(path.join(guard.directory,'stage-completion.intent.json'),intent);put(sealFile,seal);
  const approval={gate:'plan',approvals:[{by:'Sam',sha:handoffSha256,work:hash(JSON.stringify({[file]:hash(fs.readFileSync(path.join(x.options.project,file)))}))}]};
  put(x.options.approvalFile,approval);const approvalSha256=hash(fs.readFileSync(x.options.approvalFile));
  for(const record of Object.values(x.records)){
    const assignmentFile=path.join(record.guard.directory,'assignment.json'),assignment=JSON.parse(fs.readFileSync(assignmentFile));assignment.assignment.approvalSha256=approvalSha256;put(assignmentFile,assignment);
    record.intent.assignmentSha256=hash(JSON.stringify(assignment.assignment));record.intent.approvalSha256=approvalSha256;
    Object.assign(record.seal,record.intent);put(record.intentFile,record.intent);
    if(['security-review','qa'].includes(record.receipt.stage)){record.receipt.reviewedFiles[file]=x.current(file);put(record.receiptFile,record.receipt);record.seal.receiptSha256=hash(fs.readFileSync(record.receiptFile));}
    put(record.sealFile,record.seal);
  }
  put(x.stateFile,x.state);return {...x,bootstrap:{file,guard,sealFile,approval}};
}
test('preapproval planning seal requires actual later approval plus final security and QA coverage',t=>{
  const x=withBootstrap(t),result=x.verify();
  assert.deepEqual(result.contributingStages,['test-plan','backend','qa']);
  assert.ok(result.reviews.security.revisions.some(row=>row.path===x.bootstrap.file));
  assert.ok(result.reviews.qa.revisions.some(row=>row.path===x.bootstrap.file));
});
test('bootstrap cannot bypass approval, exact revisions, protected seal or either final reviewer',t=>{
  for(const mode of ['work','artifact','name','content','mode','seal','security','qa']){
    const x=withBootstrap(t);
    if(['work','artifact','name'].includes(mode)){
      const row=x.bootstrap.approval.approvals[0];if(mode==='work')row.work=hash('other');if(mode==='artifact')row.sha=hash('other');if(mode==='name')row.by='';
      put(x.options.approvalFile,x.bootstrap.approval);
    }
    if(mode==='content')fs.appendFileSync(path.join(x.options.project,x.bootstrap.file),'unapproved');
    if(mode==='mode')fs.chmodSync(path.join(x.options.project,x.bootstrap.file),0o755);
    if(mode==='seal')fs.unlinkSync(x.bootstrap.sealFile);
    if(['security','qa'].includes(mode)){
      const r=x.records[mode==='security'?'security-review':'qa'];delete r.receipt.reviewedFiles[x.bootstrap.file];put(r.receiptFile,r.receipt);r.seal.receiptSha256=hash(fs.readFileSync(r.receiptFile));put(r.sealFile,r.seal);
    }
    assert.throws(x.verify,/not covered|after QA|after security|ENOENT/);
  }
});
