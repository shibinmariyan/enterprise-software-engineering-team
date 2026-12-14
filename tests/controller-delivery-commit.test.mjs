import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {project} from './regression/harness.mjs';
import {baseline} from '../hooks/protect.mjs';
import {openAttempt} from '../skills/smsai/scripts/controller-attempt.mjs';
import {verifyControlledDelivery} from '../skills/smsai/scripts/controller-delivery.mjs';
import {prepareControlledDelivery,commitControlledDelivery} from '../skills/smsai/scripts/controller-delivery-commit.mjs';

const config=JSON.parse(fs.readFileSync(new URL('../skills/smsai/scripts/run-config.json',import.meta.url)));
const hash=value=>createHash('sha256').update(value).digest('hex');
const put=(file,value)=>fs.writeFileSync(file,JSON.stringify(value)+'\n',{mode:0o600});
// Contract-only fixture: real runner/hook receipts and Git operations, with
// explicitly constructed native lifecycle and protected seals. These tests do
// NOT establish native provenance, semantic review, or release acceptance.
function fixture(ticket){
  const f=project();f.write('docs/test/EXP-7.md','# EXP-7 test plan\n');
  if(ticket)f.must('ticket','new',ticket,'--title','Approval limit');
  f.start(ticket);f.must('begin','test-plan');
  f.hook('karen','Read',{file_path:f.file('backend/package.json')});
  f.inbox('test-plan',{changed:[],...(ticket?{files:['backend/src/approvals/limit.js']}: {})});f.must('end','test-plan');f.must('approve','plan','--by','Sam');
  f.stage('backend').stage('security-review').stage('qa');
  f.note('commit-msg.md','Implement reviewed approval limit\n'+(ticket?'\nTicket: '+ticket+'\n':''));
  const stateFile=path.join(f.runDir,'run.json'),state=JSON.parse(fs.readFileSync(stateFile));
  state.nativeHost='codex';put(stateFile,state);
  const authority=path.join(path.dirname(f.dir),path.basename(f.dir)+'-delivery');fs.mkdirSync(authority,{mode:0o700});
  const approvalFile=path.join(f.decided,'approvals','plan.json'),approvalSha256=hash(fs.readFileSync(approvalFile));
  const identities={},events=[];
  for(const stage of config.stages.filter(row=>state.stages[row.id]?.status==='done')){
    const attempt=state.stages[stage.id].spans.at(-1).id;
    const identity={session:'contract-root',agent:'contract-'+stage.id};identities[stage.id]=identity;
    const receiptFile=path.join(f.runDir,'receipts',stage.id+'.json'),receiptBytes=fs.readFileSync(receiptFile),receipt=JSON.parse(receiptBytes);
    const inboxPath=path.relative(f.dir,path.join(f.runDir,'inbox',stage.id+'.json'));
    const handoffSha256=receipt.handoff;
    const common={session:identity.session,input:hash('synthetic lifecycle'),attempts:[{stage:stage.id,attempt}]};
    for(const [tool,extra] of [['Agent',{requestedRole:stage.role,dispatchedAgent:identity.agent}],['Write',{role:stage.role,agent:identity.agent,handoffStage:stage.id,content:handoffSha256,written:true}],['AgentWait',{completed:[identity.agent]}]]){
      const event={...common,call:stage.id+'-'+tool,tool,...extra};events.push({...event,phase:'pre'},{...event,phase:'post'});
    }
    if(!receipt.changed.length&&!['security-review','qa'].includes(stage.id))continue;
    const assignment={run:state.id,stage:stage.id,attempt,role:stage.role,inboxPath,approvalSha256,approvedFiles:state.approvedFiles};
    const guard=openAttempt(authority,assignment);
    guard.claim('synthetic-call',{agent:identity.agent});guard.settle('synthetic-call',{agent:identity.agent});
    const revisions=[inboxPath,...receipt.changed].map(relative=>{const file=f.file(relative);return {path:relative,sha256:hash(fs.readFileSync(file)),mode:fs.statSync(file).mode&0o777};});
    const intent={version:1,assignmentSha256:hash(JSON.stringify(assignment)),run:state.id,stage:stage.id,attempt,role:stage.role,identity,approvalSha256,revisions};
    put(path.join(guard.directory,'stage-completion.intent.json'),intent);
    put(path.join(guard.directory,'stage-completion.seal.json'),{...intent,project:f.dir,receiptSha256:hash(receiptBytes),stateSha256:hash('historical state'),handoffSha256});
  }
  put(path.join(f.decided,'native-host.json'),{version:1,host:'codex'});
  fs.writeFileSync(path.join(f.decided,'codex-events.jsonl'),events.map(event=>JSON.stringify(event)+'\n').join(''));
  baseline(f.dir,config.pack,state.id);
  const options={project:f.dir,authority,run:state.id,approvalFile,identities,nativeHost:'codex'};
  const restriction=()=>{const evidence=verifyControlledDelivery(options);return JSON.stringify({version:1,options,stateSha256:evidence.stateSha256,evidenceSha256:evidence.evidenceSha256});};
  return {f,options,stateFile,state,restriction,refresh:()=>baseline(f.dir,config.pack,state.id)};
}

test('fixed protected commit and accept retain exact evidence binding',async()=>{
  const x=fixture(),before=x.f.sh('git rev-parse HEAD');
  const result=await commitControlledDelivery({...x.options,environment:{...x.f.env,NODE_OPTIONS:'--invalid-option'}});
  assert.equal(result.operation,'commit');assert.notEqual(result.commit.sha,before);
  assert.equal(result.commit.controllerDeliverySha256,result.evidenceSha256);
  assert.equal(JSON.parse(fs.readFileSync(x.stateFile)).controlledDelivery,true);
  const denied=x.f.run('accept');assert.notEqual(denied.code,0);assert.match(denied.out,/binding required/);
  const accepted=await commitControlledDelivery({...x.options,operation:'accept',environment:x.f.env});
  assert.equal(accepted.commit.sha,result.commit.sha);assert.equal(accepted.evidenceSha256,result.evidenceSha256);
  assert.equal(JSON.parse(fs.readFileSync(x.stateFile)).status,'accepted');
});

test('under-lock stale snapshot restriction refuses before state or Git mutation',()=>{
  const x=fixture(),request=JSON.parse(x.restriction()),before=fs.readFileSync(x.stateFile),head=x.f.sh('git rev-parse HEAD');
  request.stateSha256='0'.repeat(64);x.f.env.SMSAI_CONTROLLER_DELIVERY=JSON.stringify(request);
  const result=x.f.run('commit');assert.notEqual(result.code,0);assert.match(result.out,/snapshot changed/);
  assert.deepEqual(fs.readFileSync(x.stateFile),before);assert.equal(x.f.sh('git rev-parse HEAD'),head);
  assert.equal(x.f.sh('git diff --cached --name-only'),'');
});

test('a bound interrupted commit is recovered without a second Git commit',async()=>{
  const x=fixture(),first=await commitControlledDelivery({...x.options,environment:x.f.env});
  const state=JSON.parse(fs.readFileSync(x.stateFile)),files=state.commit.files,head=state.commit.sha;
  state.commitIntent={parent:x.f.sh('git rev-parse HEAD^'),files,branch:state.commit.branch,
    message:hash(x.f.sh('git show -s --format=%B HEAD')),treeEntries:'',changedPaths:'',controllerDeliverySha256:first.evidenceSha256};
  // sh() trims output; retain exact NUL-terminated tree/path evidence instead.
  const {spawnSync}=await import('node:child_process');
  state.commitIntent.treeEntries=spawnSync('git',['ls-tree','-rz',head,'--',...files],{cwd:x.f.dir,encoding:'utf8'}).stdout;
  state.commitIntent.changedPaths=spawnSync('git',['diff-tree','--no-commit-id','--name-only','-z','-r',head],{cwd:x.f.dir,encoding:'utf8'}).stdout;
  delete state.commit;put(x.stateFile,state);x.refresh();
  const recovered=await commitControlledDelivery({...x.options,environment:x.f.env});
  assert.equal(recovered.commit.sha,head);assert.equal(x.f.sh('git rev-list --count HEAD'),'2');
  assert.equal(JSON.parse(fs.readFileSync(x.stateFile)).commitIntent,undefined);
});

test('pending lifecycle acknowledgment cannot return successful acceptance',async()=>{
  const x=fixture();await commitControlledDelivery({...x.options,environment:x.f.env});
  const active=path.join(path.dirname(x.f.decided),'active.json'),bytes=fs.readFileSync(active);
  fs.unlinkSync(active);fs.mkdirSync(active);
  try{
    await assert.rejects(commitControlledDelivery({...x.options,operation:'accept',environment:x.f.env}),/lifecycle acknowledgment pending/);
    assert.equal(JSON.parse(fs.readFileSync(x.stateFile)).status,'accepted');
    assert.ok(fs.existsSync(path.join(path.dirname(path.dirname(x.stateFile)),'lifecycle-transition.json')));
  }finally{fs.rmdirSync(active);fs.writeFileSync(active,bytes);}
});

test('protected runs cannot drop bindings or adopt an unbound prior commit intent',()=>{
  const x=fixture();x.state.controlledDelivery=true;put(x.stateFile,x.state);x.refresh();
  for(const operation of ['commit','accept'])assert.match(x.f.run(operation).out,/binding required/);
  x.state.commitIntent={parent:'unbound'};put(x.stateFile,x.state);x.refresh();
  assert.throws(()=>prepareControlledDelivery({project:x.f.dir,command:'commit',restriction:x.restriction()}),/unbound or stale/);
});

test('revalidation catches receipt edits after preflight and refuses unsupported operations',()=>{
  const x=fixture(),guard=prepareControlledDelivery({project:x.f.dir,command:'commit',restriction:x.restriction()});
  guard.check({id:x.state.id,state:x.state});
  fs.appendFileSync(path.join(x.f.runDir,'receipts','backend.json'),' ');
  assert.throws(()=>guard.check({id:x.state.id,state:x.state}),/stale delivery receipt/);
  assert.throws(()=>prepareControlledDelivery({project:x.f.dir,command:'begin',restriction:'{}'}),/only commit and accept/);
});

test('protected staging refuses filters on reviewed files and generated ticket records',()=>{
  for(const ticket of [undefined,'EXP-7']){
    const x=fixture(ticket);
    x.f.sh(ticket?'git config filter.contract.clean "sed s/limit/changed/g"':'git config filter.contract.clean "sed s/1000/9999/g"');
    fs.writeFileSync(x.f.file('.git/info/attributes'),(ticket?'docs/changes/EXP-7/record.md':'backend/src/approvals/limit.js')+' filter=contract\n');
    x.refresh();
    const head=x.f.sh('git rev-parse HEAD');x.f.env.SMSAI_CONTROLLER_DELIVERY=x.restriction();
    const result=x.f.run('commit');assert.notEqual(result.code,0);assert.match(result.out,/Git tree differs from the reviewed or generated revision/);
    assert.equal(x.f.sh('git rev-parse HEAD'),head);assert.equal(JSON.parse(fs.readFileSync(x.stateFile)).commit,undefined);
  }
});

test('parent operation and resource limits are validated before invocation',async()=>{
  await assert.rejects(commitControlledDelivery({operation:'push'}),/operation or limits/);
  await assert.rejects(commitControlledDelivery({timeoutMs:0}),/operation or limits/);
  await assert.rejects(commitControlledDelivery({maxOutputBytes:1048577}),/operation or limits/);
});
