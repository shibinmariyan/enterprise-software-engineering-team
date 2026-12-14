// Trusted-controller primitive, not a native tool or an activated launcher.
// Project code executes only in a disposable, offline container. The caller owns
// assignment/approval validation and must bind this job to its native attempt.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {assignmentReads, MAX_CONTENT_BYTES} from './controller-scope.mjs';
import {startTestCleanupSupervisor} from './controller-test-supervisor.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const MAX_TOTAL_BYTES = 16 * MAX_CONTENT_BYTES;

const syncDirectory = directory => {
  const fd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY);
  try {fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
};
const privateDirectory = directory => {
  if(!path.isAbsolute(directory)||fs.realpathSync(directory)!==directory)throw Error('unsafe test journal directory');
  const stat=fs.lstatSync(directory);
  if(!stat.isDirectory()||stat.uid!==process.geteuid()||(stat.mode&0o077))throw Error('test journal must be controller-owned and private');
  return directory;
};
const writeRecord = (directory,name,record) => {
  const fd=fs.openSync(path.join(directory,name),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try {fs.writeFileSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  syncDirectory(directory);
};
const readRecord = (directory,name,optional=false) => {
  let fd;
  try {fd=fs.openSync(path.join(directory,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}
  catch(error){if(optional&&error.code==='ENOENT')return null;throw error;}
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.geteuid()||(stat.mode&0o077)||stat.size>4096)throw Error('unsafe test journal record');
    return JSON.parse(fs.readFileSync(fd,'utf8'));
  } finally {fs.closeSync(fd);}
};

export function prepareTestSnapshot({project, assignment, canonicalRead, assertCurrent}) {
  if (typeof canonicalRead !== 'function' || typeof assertCurrent !== 'function') throw Error('trusted test callbacks required');
  project = fs.realpathSync(project);
  const files = assignmentReads(assignment);
  if (!files.length) throw Error('empty test snapshot');
  const snapshot = [];
  let total = 0;
  for (const item of files) {
    if (assertCurrent() !== true || canonicalRead(structuredClone(item)) !== true) throw Error('test snapshot policy acknowledgement missing');
    const file = path.join(project, item.path);
    if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('unsafe test snapshot parent');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let bytes;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_CONTENT_BYTES) throw Error('unsafe test snapshot file');
      bytes = fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
    total += bytes.length;
    if (bytes.length > MAX_CONTENT_BYTES || total > MAX_TOTAL_BYTES || hash(bytes) !== item.expectedSha256) throw Error('stale or oversized test snapshot');
    snapshot.push({path:item.path,sha256:item.expectedSha256,base64:bytes.toString('base64')});
  }
  if (assertCurrent() !== true) throw Error('test assignment changed');
  return snapshot;
}

// This bootstrap runs as an unprivileged container user, never on the host.
const BOOTSTRAP = `
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>input+=chunk);
process.stdin.on('end',()=>{try{
 const job=JSON.parse(input);
 for(const file of job.files){const target=path.join('/work',file.path);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,Buffer.from(file.base64,'base64'),{flag:'wx',mode:0o600});}
 const child=spawn(job.command[0],job.command.slice(1),{cwd:'/work',stdio:['ignore','inherit','inherit'],env:{PATH:'/usr/local/bin:/usr/bin:/bin',HOME:'/tmp',TMPDIR:'/tmp',LANG:'C.UTF-8'}});
 child.on('error',()=>process.exit(127));child.on('exit',(code,signal)=>process.exit(signal?128:code));
}catch(error){console.error('test bootstrap failed');process.exit(125);}});
`;

const execute = (dockerSocket, args, input, timeoutMs, maxOutputBytes) => new Promise(resolve => {
  // Explicit Unix transport prevents inherited Docker contexts from exporting
  // private snapshots to a remote daemon. Do not change the user's config.
  const env={...process.env};
  for(const key of ['DOCKER_CONTEXT','DOCKER_HOST','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH','DOCKER_TLS']) delete env[key];
  const child = spawn('docker', ['--host','unix://'+dockerSocket,...args], {stdio:['pipe','pipe','pipe'],shell:false,env});
  const chunks = []; let size = 0, failure, settled = false;
  const stop = reason => { failure ??= reason; child.kill('SIGKILL'); };
  const timer = setTimeout(() => stop('timeout'), timeoutMs);
  const collect = chunk => {
    const remaining = maxOutputBytes - size;
    if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
    size += chunk.length;
    if (size > maxOutputBytes) stop('output-limit');
  };
  child.stdout.on('data',collect); child.stderr.on('data',collect);
  child.stdin.on('error',()=>{}); // EPIPE is accounted for by the process outcome.
  const finish = (code,signal,error) => {
    if (settled) return; settled=true; clearTimeout(timer);
    resolve({code,signal,failure:failure ?? (error ? 'docker-unavailable' : null),output:Buffer.concat(chunks).toString('utf8')});
  };
  child.on('error',error=>finish(null,null,error));child.on('close',(code,signal)=>finish(code,signal));
  child.stdin.end(input);
});

export async function runIsolatedTest({snapshot,command,image,assertCurrent,timeoutMs=60000,maxOutputBytes=262144,dockerSocket='/var/run/docker.sock',journalDirectory}) {
  if (typeof dockerSocket!=='string'||!/^\/[a-zA-Z0-9._/-]+$/.test(dockerSocket)||path.posix.normalize(dockerSocket)!==dockerSocket||dockerSocket.split('/').some(p=>p==='.'||p==='..')) throw Error('local Unix Docker socket required');
  if (typeof assertCurrent !== 'function' || assertCurrent() !== true) throw Error('current test assignment required');
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('local digest-pinned test image required');
  if (!Array.isArray(command) || !command.length || command.length > 128 || command.some(s=>typeof s!=='string'||s.includes('\0')||s.length>8192) || !command[0] || command[0].startsWith('-')) throw Error('invalid trusted test command');
  if (!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>300000||!Number.isInteger(maxOutputBytes)||maxOutputBytes<1024||maxOutputBytes>MAX_CONTENT_BYTES) throw Error('invalid test resource bound');
  // Revalidate copied input even if a caller mutated a prepared snapshot.
  snapshot=structuredClone(snapshot);
  assignmentReads({inboxPath:'.agent-team/inbox/test.json',readFiles:snapshot?.map(f=>({path:f.path,expectedSha256:f.sha256}))});
  if (!snapshot?.length) throw Error('empty test snapshot');
  let total=0;
  for (const file of snapshot) {
    if (Object.keys(file).sort().join(',')!=='base64,path,sha256'||typeof file.base64!=='string'||file.base64.length>4*Math.ceil(MAX_CONTENT_BYTES/3)) throw Error('invalid test snapshot bytes');
    const bytes=Buffer.from(file.base64,'base64');total+=bytes.length;
    if (bytes.toString('base64')!==file.base64||bytes.length>MAX_CONTENT_BYTES||total>MAX_TOTAL_BYTES||hash(bytes)!==file.sha256) throw Error('test snapshot digest mismatch');
  }
  dockerSocket=fs.realpathSync(dockerSocket);
  if (!fs.lstatSync(dockerSocket).isSocket()) throw Error('local Unix Docker socket required');
  command=[...command];
  const inspected=await execute(dockerSocket,['image','inspect','--format','{{.Id}}\n{{json .Config.Volumes}}',image],'',10000,4096);
  if (inspected.code!==0||inspected.failure||![image+'\nnull',image+'\n{}'].includes(inspected.output.trim())) throw Error('test image must be local and have no declared volumes');
  const name='smsai-test-'+randomUUID();
  let journal;
  if(journalDirectory!==undefined){
    privateDirectory(journalDirectory);
    journal=fs.mkdtempSync(path.join(journalDirectory,'test-container-'));fs.chmodSync(journal,0o700);syncDirectory(journalDirectory);
    writeRecord(journal,'reservation.json',{version:1,name,dockerSocket,image});
  }
  const proxyNames=['HTTP_PROXY','HTTPS_PROXY','FTP_PROXY','ALL_PROXY','NO_PROXY'];
  const proxyOverrides=proxyNames.flatMap(key=>['--env',key+'=','--env',key.toLowerCase()+'=']);
  const args=['create','--pull','never','--name',name,'--label','org.smsai.test='+name,'--log-driver','none','--no-healthcheck','--network','none','--ipc','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--cpus','1','--user','65532:65532','--tmpfs','/work:rw,exec,nosuid,nodev,size=64m,mode=1777','--tmpfs','/tmp:rw,nosuid,nodev,size=16m,mode=1777','--workdir','/work',...proxyOverrides,'--env','NODE_OPTIONS=','--env','NODE_PATH=','--entrypoint','node','-i',image,'-e',BOOTSTRAP];
  // No project code can run until creation is confirmed by its immutable ID.
  // A timed-out create may complete later, but leaves only a stopped container.
  // A separate trusted process owns cleanup after this controller disappears.
  // It must acknowledge readiness before Docker creation can begin.
  const releaseSupervisor=journal?await startTestCleanupSupervisor({directory:journal,dockerSocket}):null;
  let cleanupVerified=false;
  try {
  const created=await execute(dockerSocket,args,'',10000,4096);
  const id=created.code===0&&!created.failure&&/^[a-f0-9]{64}$/.test(created.output.trim()) ? created.output.trim() : null;
  let outcome;
  if (!id) {
    await execute(dockerSocket,['rm','-f','-v',name],'',10000,4096);
    outcome={...created,failure:'container-create-unconfirmed'};
  } else {
    try {
      // Persist the immutable identity before allowing any project code to run.
      if(journal)writeRecord(journal,'created.json',{version:1,id});
      outcome=assertCurrent()===true
        ? await execute(dockerSocket,['start','-a','-i',id],JSON.stringify({files:snapshot,command}),timeoutMs,maxOutputBytes)
        : {code:null,signal:null,failure:'assignment-changed',output:''};
    } catch (error) {
      outcome={code:null,signal:null,failure:'assignment-check-failed',output:''};
    } finally {
      // Killing the attached Docker client alone does not stop the workload.
      await execute(dockerSocket,['rm','-f','-v',id],'',10000,4096);
      const remaining=await execute(dockerSocket,['container','ls','-a','--filter','id='+id,'--format','{{.ID}}'],'',10000,4096);
      cleanupVerified=remaining.code===0&&!remaining.failure&&remaining.output.trim()==='';
      if(cleanupVerified&&journal)writeRecord(journal,'cleanup.json',{version:1,id,cleanupVerified:true});
    }
  }
  const current=assertCurrent()===true;
  const manifest=snapshot.map(({path,sha256})=>({path,sha256}));
  return {...outcome,containerId:id,containerName:name,cleanupVerified,assignmentCurrent:current,passed:outcome.code===0&&!outcome.signal&&!outcome.failure&&cleanupVerified&&current,image,command,manifest,snapshotSha256:hash(JSON.stringify(manifest))};
  } finally {
    if(releaseSupervisor){
      const released=await releaseSupervisor(cleanupVerified);
      if(cleanupVerified&&released!==true)throw Error('test cleanup supervisor failed');
    }
  }
}

// Explicit trusted-operator recovery only. Removing a recorded workload never
// settles its native claim, accepts its results, or authorizes a retry/commit.
export async function reconcileTestContainer({directory,dockerSocket}) {
  privateDirectory(directory);
  const reservation=readRecord(directory,'reservation.json'),created=readRecord(directory,'created.json',true);
  if(!reservation||Object.keys(reservation).sort().join(',')!=='dockerSocket,image,name,version'||reservation.version!==1
    ||!/^smsai-test-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(reservation.name)||!/^sha256:[a-f0-9]{64}$/.test(reservation.image))throw Error('invalid test reservation');
  if(created&&(Object.keys(created).sort().join(',')!=='id,version'||created.version!==1||!/^[a-f0-9]{64}$/.test(created.id)))throw Error('invalid test container identity');
  // Transport comes from the trusted caller, and must match the persisted local
  // daemon. A journal cannot redirect recovery to another daemon.
  if(typeof dockerSocket!=='string'||!path.isAbsolute(dockerSocket)||fs.realpathSync(dockerSocket)!==reservation.dockerSocket
    ||!fs.lstatSync(reservation.dockerSocket).isSocket())throw Error('test recovery daemon mismatch');
  const socket=reservation.dockerSocket,name=reservation.name;
  const inspected=await execute(socket,['container','inspect','--format','{{.Id}}\n{{index .Config.Labels "org.smsai.test"}}\n{{.Name}}',name],'',10000,4096);
  let id=created?.id;
  if(inspected.code===0&&!inspected.failure){
    const fields=inspected.output.trim().split('\n');
    if(fields.length!==3||!/^[a-f0-9]{64}$/.test(fields[0])||fields[1]!==name||fields[2]!=='/'+name||(id&&id!==fields[0]))throw Error('test recovery ownership mismatch');
    id=fields[0];
    if(!created)writeRecord(directory,'created.json',{version:1,id});
    await execute(socket,['rm','-f','-v',id],'',10000,4096);
  } else if(!id){
    // A timed-out create may still finish later. Absence cannot establish that
    // this unresolved reservation is safe; retain it for operator reconciliation.
    return {cleanupVerified:false,reason:'container-create-unconfirmed'};
  }
  const remaining=await execute(socket,['container','ls','-a','--filter','id='+id,'--format','{{.ID}}'],'',10000,4096);
  if(remaining.code!==0||remaining.failure||remaining.output.trim()!=='')return {cleanupVerified:false,reason:'container-absence-unverified'};
  const cleanup=readRecord(directory,'cleanup.json',true);
  if(cleanup){
    if(Object.keys(cleanup).sort().join(',')!=='cleanupVerified,id,version'||cleanup.version!==1||cleanup.id!==id||cleanup.cleanupVerified!==true)throw Error('invalid test cleanup record');
  }else writeRecord(directory,'cleanup.json',{version:1,id,cleanupVerified:true});
  return {cleanupVerified:true,containerId:id};
}
