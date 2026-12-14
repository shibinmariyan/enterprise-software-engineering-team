// Bounded foreground offline fixture broker, not a production launcher/service.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const [cidFile,evidence,runtime,image,socket]=process.argv.slice(2);
if(!path.isAbsolute(evidence)||!path.isAbsolute(runtime)||!socket?.startsWith('/'))throw Error('trusted absolute broker paths required');
fs.mkdirSync(evidence,{mode:0o700});
const {runIsolatedTest}=await import(pathToFileURL(path.join(runtime,'skills/smsai/scripts/controller-test.mjs')));
const hash=x=>createHash('sha256').update(x).digest('hex');
const env={...process.env};for(const key of ['DOCKER_CONTEXT','DOCKER_HOST','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH','DOCKER_TLS'])delete env[key];
const docker=(args,input='')=>spawnSync('docker',['--host','unix://'+socket,...args],{env,input,encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024});
const pull=String.raw`const fs=require('node:fs'),crypto=require('node:crypto');const file='/tmp/authority/test-request.json';if(!fs.existsSync(file))process.exit(0);const stat=fs.lstatSync(file);if(!stat.isFile()||stat.nlink!==1||stat.uid!==0||(stat.mode&0o077))throw Error('unsafe request');const raw=fs.readFileSync(file,'utf8'),request=JSON.parse(raw);if(typeof request.stateFile!=='string'||!/^\/tmp\/af-regression-[A-Za-z0-9]+\/fx-1\/\.agent-team\/runs\/enterprise-software-engineering-team\/[A-Za-z0-9-]+\/run\.json$/.test(request.stateFile)||typeof request.approvalFile!=='string'||!request.approvalFile.startsWith('/tmp/authority/'))throw Error('unsafe authority');const root=request.stateFile.split('/').slice(0,3).join('/'),st=fs.lstatSync(root);if(!st.isDirectory()||st.uid!==0||(st.mode&0o077)||fs.realpathSync(request.stateFile)!==request.stateFile||fs.realpathSync(request.approvalFile)!==request.approvalFile)throw Error('unsafe authority ownership');const state=JSON.parse(fs.readFileSync(request.stateFile)),a=request.assignment,s=state.stages[a.stage],current=state.id===a.run&&state.status==='active'&&s.status==='running'&&s.spans.at(-1).id===a.attempt&&JSON.stringify(state.approvedFiles)===JSON.stringify(a.approvedFiles)&&crypto.createHash('sha256').update(fs.readFileSync(request.approvalFile)).digest('hex')===a.approvalSha256;process.stdout.write(JSON.stringify({request,current,requestSha256:crypto.createHash('sha256').update(raw).digest('hex')}));`;
let id,done=false,seenRunning=false,lastFetchError;
const deadline=Date.now()+60000;
while(Date.now()<deadline){
 if(!id&&fs.existsSync(cidFile)){const candidate=fs.readFileSync(cidFile,'utf8').trim();if(candidate){if(!/^[a-f0-9]{64}$/.test(candidate))throw Error('invalid controller container identity');id=candidate;}}
 if(id){
  const fetched=docker(['exec','--user','0:0',id,'node','-e',pull]);
  if(fetched.status===0&&fetched.stdout){
   const {request,current,requestSha256}=JSON.parse(fetched.stdout);
   // Fixed synthetic fixture contract: the child cannot choose executable,
   // image, resource policy, test path, or export unrelated project contents.
   const paths=['backend/src/approvals/approval.service.js','tests/controller-native.cjs'];
   if(!current||request.image!==image||JSON.stringify(request.command)!==JSON.stringify(['node','tests/controller-native.cjs'])
    ||request.timeoutMs!==5000||request.maxOutputBytes!==4096||request.assignment.role!=='herbie'||request.assignment.stage!=='backend'
    ||JSON.stringify(request.snapshot.map(f=>f.path))!==JSON.stringify(paths)
    ||JSON.stringify(request.assignment.readFiles)!==JSON.stringify(request.snapshot.map(f=>({path:f.path,expectedSha256:f.sha256})))
    ||!/^[a-f0-9-]{36}$/.test(request.nonce))throw Error('host test fixture assignment mismatch');
   const assertCurrent=()=>{const r=docker(['exec','--user','0:0',id,'node','-e',pull]);if(r.status!==0||!r.stdout)return false;const next=JSON.parse(r.stdout);return next.current===true&&next.requestSha256===requestSha256;};
   let result,error;
   try{result=await runIsolatedTest({...request,dockerSocket:socket,journalDirectory:evidence,assertCurrent});}
   catch(e){error=e.message;}
   const response=JSON.stringify({nonce:request.nonce,...(error?{error}:{result})});
   const pushed=docker(['exec','-i','--user','0:0',id,'node','-e',"const fs=require('node:fs');let raw='';process.stdin.setEncoding('utf8');process.stdin.on('data',v=>raw+=v);process.stdin.on('end',()=>{const file='/tmp/authority/test-response.json',temporary=file+'.pending';try{fs.writeFileSync(temporary,raw,{flag:'wx',mode:0o600});fs.linkSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}});"],response);
   fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify({scope:'Actual native request to sibling offline Docker executor; synthetic model/task, no production launcher or benchmark claim',passed:!error&&pushed.status===0&&result?.passed===true,requestSha256,resultSha256:hash(JSON.stringify(result??null)),responseDelivered:pushed.status===0,error:error??null,result:result??null},null,2)+'\n');
   if(error||pushed.status!==0||!result.passed)process.exitCode=1;
   done=true;break;
  }
  if(fetched.status!==0&&fetched.stderr!==lastFetchError){lastFetchError=fetched.stderr;process.stderr.write(fetched.stderr.slice(0,2048));}
  const state=docker(['inspect','--format','{{.State.Status}}',id]);
  const status=state.stdout.trim();
  if(status==='running')seenRunning=true;
  else if(seenRunning||state.status!==0||!['created','restarting'].includes(status))break;
 }
 await new Promise(resolve=>setTimeout(resolve,100));
}
if(!done)throw Error('native test request not received before controller termination/deadline');
