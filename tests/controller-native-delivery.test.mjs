// Opt-in real native CLI/Docker correctness workflow. The Responses transport is
// deterministic and offline: pass verdicts prove mediation, not semantic review
// or application performance. Only this disposable fixture receives Git commits.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {project,TMP} from './regression/harness.mjs';
import {launchControlledStage} from '../skills/smsai/scripts/controller-launcher.mjs';
import {verifyControlledDelivery} from '../skills/smsai/scripts/controller-delivery.mjs';
import {commitControlledDelivery} from '../skills/smsai/scripts/controller-delivery-commit.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
function transport(role,actions){return `import http from 'node:http';
const actions=${JSON.stringify(actions)},role=${JSON.stringify(role)};let roots=0,children=0,requests=0;
const call=(id,name,args,namespace)=>({type:'function_call',call_id:id,name,namespace,arguments:JSON.stringify(args)});
const done=id=>({type:'message',id,role:'assistant',content:[{type:'output_text',text:'Offline correctness fixture complete.'}]});
http.createServer(async(req,res)=>{try{let raw='';for await(const c of req){raw+=c;if(raw.length>2097152)throw Error('request bound')}const body=JSON.parse(raw);if(++requests>32)throw Error('turn bound');let item;
if(body.input.some(x=>x.type==='message'&&x.role==='developer'&&(JSON.stringify(x).includes('SMSAI_CHILD')||JSON.stringify(x).includes('Only controlled/controlled_read MCP tools are available.')))){const action=actions[children++];item=action?call('child-'+children,action.name,action.args,'mcp__smsai'):done('child-done')}
else if(++roots===1)item=call('dispatch','spawn_agent',{agent_type:role,message:'Perform assigned offline correctness operations',fork_context:false},'multi_agent_v1');
else if(roots===2){const output=body.input.findLast(x=>x.type==='function_call_output'&&x.call_id==='dispatch'),child=String(output?.output).match(/[0-9a-f]{8}-[0-9a-f-]{27,}/)?.[0];if(!child)throw Error('missing native child');item=call('wait','wait_agent',{targets:[child],timeout_ms:10000},'multi_agent_v1')}else item=done('root-done');
const id='offline-'+requests,events=[{type:'response.created',response:{id}},{type:'response.output_item.done',item},{type:'response.completed',response:{id,usage:{input_tokens:0,output_tokens:0,total_tokens:0}}}];res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(e=>'event: '+e.type+'\\ndata: '+JSON.stringify(e)+'\\n\\n').join(''));
}catch(e){res.writeHead(500);res.end(String(e))}}).listen(8123,'127.0.0.1',()=>process.stdout.write('READY\\n'));`;}
const enabled=process.env.SMSAI_NATIVE_DELIVERY_TEST==='1';
const terminal=process.env.SMSAI_NATIVE_DELIVERY_MODE==='terminal';
const controlled=terminal||process.env.SMSAI_NATIVE_DELIVERY_MODE==='controlled';
// Same scripted Responses events as the container fixture, served by a local
// parent-side process. Production-mode correctness uses the maintained broker;
// this explicit loopback exception never contacts a real model/provider.
async function terminalDelivery(options){
  const {nativeHost,environment,...configuration}=options;
  const configFile=path.join(TMP,'terminal-delivery-'+(options.operation??'commit')+'.json');
  fs.writeFileSync(configFile,JSON.stringify({version:1,operation:'commit',...configuration,environment:Object.fromEntries(['HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS'].map(key=>[key,environment[key]]))}),{mode:0o600});
  const child=spawn(process.execPath,[new URL('../bin/smsai.mjs',import.meta.url).pathname,'protected-delivery','--config',configFile],{env:{PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',chunk=>out+=chunk);child.stderr.on('data',chunk=>err+=chunk);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  assert.equal(code,0,err);return JSON.parse(out);
}
async function terminalLaunch(options){
  const assignmentFile=path.join(TMP,'terminal-'+options.assignment.stage+'-assignment.json');
  const configFile=path.join(TMP,'terminal-'+options.assignment.stage+'-config.json');
  const {assignment,mode,...configuration}=options;
  fs.writeFileSync(assignmentFile,JSON.stringify(assignment),{mode:0o600});
  fs.writeFileSync(configFile,JSON.stringify({version:1,...configuration,assignmentFile}),{mode:0o600});
  const child=spawn(process.execPath,[new URL('../bin/smsai.mjs',import.meta.url).pathname,'protected-stage','--config',configFile],{env:{PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',chunk=>out+=chunk);child.stderr.on('data',chunk=>err+=chunk);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  assert.equal(code,0,err);const result=JSON.parse(out);return {...result,host:{seal:result.host}};
}
async function localProvider(script,privateSeed){
  const code=script.replace('http.createServer(', 'const server=http.createServer(')
    .replace('.listen(8123,', '.listen(0,')
    .replace("process.stdout.write('READY\\n')", "process.stdout.write(JSON.stringify({port:server.address().port})+'\\n')")
    .replace('const body=JSON.parse(raw);', 'if(raw.includes('+JSON.stringify(privateSeed)+'))throw Error("unassigned private input leaked");const body=JSON.parse(raw);');
  assert.ok(code.includes('server.address().port'));
  const child=spawn(process.execPath,['-e',code],{env:{PATH:process.env.PATH},stdio:['ignore','pipe','ignore']});
  const exited=new Promise(resolve=>child.once('close',resolve));
  try{
    const port=await new Promise((resolve,reject)=>{
      const lines=readline.createInterface({input:child.stdout});
      const timer=setTimeout(()=>{lines.close();reject(Error('local fixture startup timeout'));},5000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});
      child.once('exit',()=>{clearTimeout(timer);reject(Error('local fixture exited'));});
      lines.once('line',line=>{clearTimeout(timer);lines.close();try{const value=JSON.parse(line);assert.ok(Number.isInteger(value.port)&&value.port>0&&value.port<65536);resolve(value.port);}catch(error){reject(error);}});
    });
    return {endpoint:'http://127.0.0.1:'+port+'/v1/responses',async close(){child.kill('SIGKILL');await exited;}};
  }catch(error){child.kill('SIGKILL');await exited;throw error;}
}
test('actual native '+(controlled?'parent-broker ':'')+'protected planning, approval, implementation and reviews deliver a bound disposable commit',{skip:!enabled,timeout:300000},async()=>{
  const retained=fs.mkdtempSync('/tmp/smsai-native-delivery-evidence-');fs.chmodSync(retained,0o700);
  // Retain actual native lifecycle/seals for review after the disposable project
  // is removed. These synthetic fixture artifacts stay outside the package.
  console.log('Native delivery evidence: '+retained);
  // The fixed offline host profile uses opus-tier review/planning roles and
  // sonnet-tier implementation roles, matching the runner's opus model table.
  const f=project(),privateSeed='offline-unassigned-private-seed-4ad51b';
  if(controlled)fs.writeFileSync(f.file('.env.private'),privateSeed+'\n',{mode:0o600});
  f.must('start','--models','opus','--host','codex');
  f.must('skip','onboarding','requirements','design','db-assessment','db-design','db-alignment','frontend','infrastructure','db-review','--by','Sam','--why','offline correctness scope');
  if(terminal)fs.mkdirSync(f.env.AGENT_TEAM_RECORDS,{mode:0o700});
  fs.chmodSync(f.dir,0o700);for(const key of ['HOME','AGENT_TEAM_STATE'])fs.chmodSync(f.env[key],0o700);
  const authority=path.join(TMP,'native-delivery-authority');fs.mkdirSync(authority,{mode:0o700});
  const approvalFile=path.join(f.decided,'approvals/plan.json'),identities={},source='backend/src/approvals/approval.service.js',planning='docs/test/EXP-7.md';
  fs.mkdirSync(path.dirname(f.file(planning)),{recursive:true});
  const baselineSource=fs.readFileSync(f.file(source),'utf8'),replacement=baselineSource+'// Offline native controlled workflow.\n';
  const handoffs={
    'test-plan':{changed:[planning],strategy:'unit',cases:['AC1'],testabilityFindings:[],files:[planning],baseline:'not measured'},
    backend:{changed:[source],summary:'Offline controlled edit',tests:'not run',dependencies:[],criteriaDone:[],deviations:[],localChoices:[],notRun:['application tests'],notVerified:['semantic correctness']},
    'security-review':{changed:[],verdict:'pass',findings:[],covered:['transport only'],notRun:['semantic review'],owasp:[],notVerified:['application security']},
    qa:{changed:[],verdict:'pass',results:['transport only'],defects:[],verified:[],verifiedAgainstMock:[],notRunCriteria:['application acceptance'],notVerified:['application correctness'],changeRecord:''}
  };
  const roles={'test-plan':'karen',backend:'herbie','security-review':'edith',qa:'karen'};
  for(const stage of ['test-plan','backend','security-review','qa']){
    f.must('begin',stage);const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'run.json'))),bootstrap=stage==='test-plan';
    const inboxPath=path.relative(f.dir,path.join(f.runDir,'inbox',stage+'.json'));
    const writes=bootstrap?[[planning,'# Offline test plan\n']]:stage==='backend'?[[source,replacement]]:[];
    const reads=bootstrap?['backend/package.json']:['backend/package.json',planning,source];
    const assignment={run:state.id,stage,attempt:state.stages[stage].spans.at(-1).id,role:roles[stage],inboxPath,files:writes.map(([file])=>({path:file,expectedSha256:fs.existsSync(f.file(file))?hash(fs.readFileSync(f.file(file))):'absent'})),readFiles:reads.map(file=>({path:file,expectedSha256:hash(fs.readFileSync(f.file(file)))})),...(bootstrap?{bootstrap:true}:{approvalSha256:hash(fs.readFileSync(approvalFile)),approvedFiles:state.approvedFiles})};
    const actions=[...assignment.readFiles.map(row=>({name:'controlled_read',args:row})),...writes.map(([file,content])=>({name:'controlled',args:{path:file,expectedSha256:assignment.files.find(row=>row.path===file).expectedSha256,content}})),{name:'controlled',args:{path:inboxPath,expectedSha256:'absent',content:JSON.stringify(handoffs[stage])}}];
    // One launch intent per attempt, but all attempts share the same protected
    // delivery authority. Launch metadata has its own private sibling authority.
    const launchAuthority=path.join(TMP,'native-delivery-launch-'+stage);fs.mkdirSync(launchAuthority,{mode:0o700});
    const script=transport(roles[stage],actions),transportScript=path.join(TMP,'native-delivery-'+stage+'.mjs');fs.writeFileSync(transportScript,script,{mode:0o600});
    const options={project:f.dir,authority:launchAuthority,deliveryAuthority:authority,assignment,approvalFile,environment:Object.fromEntries(['HOME','AGENT_TEAM_STATE','AGENT_TEAM_RECORDS'].map(key=>[key,f.env[key]])),timeoutMs:45000};
    let result;
    if(controlled){
      const local=await localProvider(script,privateSeed);
      const credentialFile=path.join(TMP,'native-delivery-test-token'),modelCatalogFile=path.join(TMP,'native-delivery-test-catalog.json');
      fs.writeFileSync(credentialFile,'offline-fixture-token',{mode:0o600});
      fs.copyFileSync(new URL('../skills/smsai/scripts/controller-native-model.json',import.meta.url),modelCatalogFile);fs.chmodSync(modelCatalogFile,0o600);
      try{
        // The catalog is explicitly synthetic. This tests broker and lifecycle
        // compatibility with the pinned native CLI, not real model metadata.
        const {startSupervisedControlledLaunch}=await import('../skills/smsai/scripts/controller-recovery.mjs');
        const launch=terminal?terminalLaunch:process.env.SMSAI_NATIVE_DELIVERY_DIRECT==='1'?launchControlledStage:startSupervisedControlledLaunch;
        result=await launch({...options,mode:'foreground-controlled',models:{opus:'smsai-fixture-model',sonnet:'smsai-fixture-model'},modelCatalogFile,task:'Perform only the assigned offline correctness operations.',provider:{endpoint:local.endpoint,credentialFile,allowLoopbackTest:true}});
        assert.equal(result.scope,'protected-host-stage');
        assert.equal(JSON.stringify(result).includes(privateSeed),false);
        assert.equal(JSON.stringify(result).includes('offline-fixture-token'),false);
        assert.equal(fs.readFileSync(f.file('.env.private'),'utf8'),privateSeed+'\n');
      }finally{await local.close();}
    }else result=await launchControlledStage({...options,mode:'foreground-synthetic-host',disposableRoot:TMP,transportScript,transportSha256:hash(script)});
    fs.writeFileSync(path.join(retained,stage+'.json'),JSON.stringify(result)+'\n',{mode:0o600});
    identities[stage]=result.host.seal.identity;
    assert.equal(result.host.seal.receiptSha256,hash(fs.readFileSync(path.join(f.runDir,'receipts',stage+'.json'))));
    if(bootstrap){assert.equal(fs.existsSync(approvalFile),false);f.must('approve','plan','--by','Sam');}
  }
  f.note('commit-msg.md','Verify controlled native delivery\n');
  const runDirectory=f.runDir,state=JSON.parse(fs.readFileSync(path.join(runDirectory,'run.json')));
  const options={project:f.dir,authority,run:state.id,approvalFile,identities,nativeHost:'codex'};
  const evidence=verifyControlledDelivery(options);assert.deepEqual(evidence.contributingStages,['test-plan','backend']);
  const deliver=terminal?terminalDelivery:commitControlledDelivery;
  const committed=await deliver({...options,environment:f.env});
  assert.equal(committed.commit.controllerDeliverySha256,committed.evidenceSha256);
  const accepted=await deliver({...options,operation:'accept',environment:f.env});
  assert.equal(accepted.commit.sha,committed.commit.sha);assert.equal(JSON.parse(fs.readFileSync(path.join(runDirectory,'run.json'))).status,'accepted');
  fs.writeFileSync(path.join(retained,'delivery.json'),JSON.stringify({evidence,committed,accepted,state:JSON.parse(fs.readFileSync(path.join(runDirectory,'run.json')))})+'\n',{mode:0o600});
});
