import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {project} from './harness.mjs';

function fixture() {
 const f=project();
 f.must('start','--models','sonnet');
 f.must('skip','onboarding','requirements','design','db-assessment','db-design','db-alignment','db-review','--by','Sam','--why','fixture');
 return f.planned();
}
const roles={backend:'herbie',frontend:'friday',infrastructure:'dum-e'};
test('code-writing stages refuse every competing order without changing state or protected records',()=>{
 for(const first of Object.keys(roles))for(const second of Object.keys(roles)){
  if(first===second)continue;
  const f=fixture(); f.must('begin',first);
  const paths=[path.join(f.runDir,'run.json'),path.join(f.decided,'manifest.json')];
  const bytes=paths.map(p=>fs.readFileSync(p));
  const r=f.run('begin',second);
  assert.notEqual(r.code,0,`${first} / ${second}`);
  assert.match(r.out,/still running/);
  paths.forEach((p,i)=>assert.deepEqual(fs.readFileSync(p),bytes[i],p));
 }
});
test('a stale specialist cannot overwrite another stage through file or shell tools',()=>{
 const f=fixture(); f.must('begin','backend');
 const file=f.file('src/shared/types.ts');
 const initial='export const base = 1;\n';f.write('src/shared/types.ts',initial);
 for(const [tool,input] of [['Write',{file_path:file,content:'stale'}],['Bash',{command:'echo stale > src/shared/types.ts'}]]){
  const r=f.hook('friday',tool,input,()=>fs.writeFileSync(file,'stale'));
  assert.equal(r.decision,'deny');assert.match(r.reason,/code-writing stage/);
  assert.equal(fs.readFileSync(file,'utf8'),initial);
 }
 assert.equal(f.hook('friday','Read',{file_path:file}).decision,'pass');
});
test('document-only assessment stages retain parallel execution',()=>{
 const f=project();f.must('start','--models','sonnet');
 f.must('skip','onboarding','requirements','--by','Sam','--why','fixture');
 f.must('begin','design');f.must('begin','db-assessment');
 const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'run.json')));
 assert.equal(state.stages.design.status,'running');assert.equal(state.stages['db-assessment'].status,'running');
});

test('legacy overlapping code stages and missing active assignments deny mutations and handoffs', async () => {
 const {decide}=await import('../../hooks/policy.mjs');
 const policy=JSON.parse(fs.readFileSync(new URL('../../hooks/policy.json',import.meta.url)));
 const dir='/synthetic'; const run='legacy';
 for(const stages of [{},{backend:{status:'running'},frontend:{status:'running'}}]){
  for(const role of ['herbie','friday']){
   for(const [tool,input] of [
    ['Write',{file_path:`${dir}/src/shared.ts`,content:'x'}],
    ['Bash',{command:'node build.mjs'}],
    ['Write',{file_path:`${dir}/.agent-team/runs/${policy.pack}/${run}/inbox/${role==='herbie'?'backend':'frontend'}.json`,content:'{}'}],
   ]){
    const r=decide(policy,{agent_type:`${policy.pluginId}:${role}`,tool_name:tool,tool_input:input},dir,run,p=>p,{stages});
    assert.equal(r.decision,'deny',`${role} ${tool}`);
   }
   assert.equal(decide(policy,{agent_type:`${policy.pluginId}:${role}`,tool_name:'Read',tool_input:{file_path:`${dir}/src/shared.ts`}},dir,run,p=>p,{stages}).decision,'pass');
  }
 }
});

test('Karen writes during test-plan or QA only when it is the single active code-writing stage', async () => {
 const {decide}=await import('../../hooks/policy.mjs');
 const policy=JSON.parse(fs.readFileSync(new URL('../../hooks/policy.json',import.meta.url)));
 const call=(stages)=>decide(policy,{agent_type:`${policy.pluginId}:karen`,tool_name:'Write',tool_input:{file_path:'/synthetic/tests/example.test.js',content:'x'}},'/synthetic','run',p=>p,{stages});
 assert.equal(call({'test-plan':{status:'running'}}).decision,'pass');
 assert.equal(call({'test-plan':{status:'done'},backend:{status:'running'}}).decision,'deny');
 assert.equal(call({'test-plan':{status:'done'},backend:{status:'done'},qa:{status:'running'}}).decision,'pass');
 assert.equal(call({'test-plan':{status:'running'},qa:{status:'running'}}).decision,'deny');
});


test('stage attempts and receipts keep configured models separate from unknown execution identity', () => {
 const f=project().start().planned();
 const expected={status:'unknown',provider:null,models:[],source:null,verified:false};
 f.must('begin','backend');
 const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'run.json')));
 assert.deepEqual(state.stages.backend.spans.at(-1).executionIdentity,expected);
 f.hook('herbie','Read',{file_path:f.file('backend/package.json')});
 f.write('backend/src/approvals/limit.js','module.exports = { LIMIT: 1000 };\n');
 f.inbox('backend');f.must('end','backend');
 const receipt=JSON.parse(fs.readFileSync(path.join(f.runDir,'receipts/backend.json')));
 assert.deepEqual(receipt.executionIdentity,expected);
 assert.equal(receipt.attemptId,state.stages.backend.spans.at(-1).id);
});
