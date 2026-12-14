// Dormant read-only verifier for a trusted protected parent. Inputs, including
// identities/nativeHost, must come from protected host ingestion, never a child.
// This snapshot is evidence, not commit permission: the eventual mutator must
// serialize revalidation with its Git mutation and retain the evidence digest.
import fs from 'node:fs';
import {isBootstrapAssignment,verifyBootstrapApproval} from './controller-bootstrap.mjs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

const config=JSON.parse(fs.readFileSync(new URL('./run-config.json',import.meta.url)));
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const own=(value,key)=>value&&Object.hasOwn(value,key)?value[key]:undefined;
function relative(value){
  if(typeof value!=='string'||!value||value.includes('\\')||path.posix.normalize(value)!==value||path.isAbsolute(value)||value.split('/').some(p=>['.','..','.git'].includes(p)))throw Error('unsafe delivery revision path');
  return value;
}
function privateDirectory(directory){
  if(!path.isAbsolute(directory)||fs.realpathSync(directory)!==directory)throw Error('unsafe delivery authority');
  const st=fs.lstatSync(directory);
  if(!st.isDirectory()||st.uid!==process.geteuid()||(st.mode&0o077))throw Error('delivery authority must be private and controller-owned');
}

export function verifyControlledDelivery({project,authority,run,approvalFile,identities,nativeHost}){
  project=fs.realpathSync(project);privateDirectory(authority);
  if(typeof run!=='string'||!/^[A-Za-z0-9-]+$/.test(run)||!identities||nativeHost!=='codex')throw Error('missing or unsupported trusted delivery binding');
  const observed=new Map();
  const read=(file,privateFile=false)=>{
    if(fs.realpathSync(path.dirname(file))!==path.dirname(file))throw Error('unsafe delivery parent');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
      const st=fs.fstatSync(fd);
      if(!st.isFile()||st.nlink!==1||st.size>16777216||privateFile&&(st.uid!==process.geteuid()||(st.mode&0o077)))throw Error('unsafe delivery evidence file');
      const bytes=fs.readFileSync(fd),revision=(st.mode&0o777).toString(8)+':'+hash(bytes);
      if(observed.has(file)&&observed.get(file).revision!==revision)throw Error('delivery evidence changed during verification');
      observed.set(file,{revision,privateFile});return {bytes,revision};
    }finally{fs.closeSync(fd);}
  };
  const json=(file,privateFile=false)=>JSON.parse(read(file,privateFile).bytes);
  const runDirectory=path.join(project,'.agent-team','runs',config.pack,run);
  const stateFile=path.join(runDirectory,'run.json'),activeFile=path.join(path.dirname(runDirectory),'ACTIVE');
  if(read(activeFile).bytes.toString().trim()!==run)throw Error('stale delivery ACTIVE');
  const state=json(stateFile),approvalSha256=hash(read(approvalFile).bytes);
  if(state.id!==run||state.status!=='active'||state.solo||!isDeepStrictEqual(state.nativeHost,nativeHost))throw Error('stale delivery run or native host');
  const receipts=new Map(),stages=[],files=new Set(),developerFiles=new Set(),bootstrapFiles=new Set(),journals=new Map();
  let bootstrapApprovalChecked=false;
  for(const stage of config.stages){
    const current=own(state.stages,stage.id),receiptFile=path.join(runDirectory,'receipts',stage.id+'.json');
    // Absent optional stages are the runner's skip/trigger gate responsibility.
    // A receipt cannot disappear from verification merely by clearing its state.
    if(!current){if(fs.existsSync(receiptFile)||!stage.optional)throw Error('missing delivery stage');continue;}
    if(current.status!=='done'||current.spans?.at(-1)?.outcome!=='completed'||stage.verdict&&current.verdict!=='pass')throw Error('unfinished or stale delivery stage');
    const attempt=current.spans.at(-1).id;
    if(typeof attempt!=='string'||!attempt||attempt.length>256)throw Error('invalid delivery attempt');
    const receiptBytes=read(receiptFile).bytes,receipt=JSON.parse(receiptBytes);
    if(receipt.stage!==stage.id||receipt.role!==stage.role||receipt.attemptId!==attempt||!Array.isArray(receipt.changed))throw Error('stale delivery receipt');
    // Noncontributing bootstrap receipts are still observed, but do not invent
    // protected provenance for them. Every contributing receipt and both final
    // reviewers require the existing stage primitive's genuine protected seal.
    if(!receipt.changed.length&&!['security-review',config.commit.after].includes(stage.id))continue;
    const directory=path.join(authority,'attempt-'+hash(JSON.stringify([run,stage.id,attempt])));
    privateDirectory(directory);
    if(fs.existsSync(path.join(directory,'blocked.json')))throw Error('blocked delivery attempt');
    const assignment=json(path.join(directory,'assignment.json'),true);
    const a=assignment.assignment,identity=own(identities,stage.id),bootstrap=isBootstrapAssignment(a);
    if(bootstrap&&!bootstrapApprovalChecked){
      verifyBootstrapApproval({runDirectory,approval:json(approvalFile),read,changed:file=>path.join(project,file)});
      bootstrapApprovalChecked=true;
    }
    const inbox=path.relative(project,path.join(runDirectory,'inbox',stage.id+'.json')).split(path.sep).join('/');
    if(assignment.version!==1||a?.run!==run||a.stage!==stage.id||a.attempt!==attempt||a.role!==stage.role||a.inboxPath!==inbox
      ||!bootstrap&&(a.approvalSha256!==approvalSha256||!isDeepStrictEqual(a.approvedFiles,state.approvedFiles)))throw Error('stale delivery assignment or approval');
    if(typeof identity?.session!=='string'||!identity.session||typeof identity.agent!=='string'||!identity.agent)throw Error('missing trusted native identity');
    const intent=json(path.join(directory,'stage-completion.intent.json'),true);
    const seal=json(path.join(directory,'stage-completion.seal.json'),true);
    const {project:sealedProject,receiptSha256,stateSha256,handoffSha256,...sealedIntent}=seal;
    if(!isDeepStrictEqual(intent,sealedIntent)||intent.version!==1||intent.assignmentSha256!==hash(JSON.stringify(a))
      ||intent.run!==run||intent.stage!==stage.id||intent.attempt!==attempt||intent.role!==stage.role||intent.approvalSha256!==(bootstrap?null:approvalSha256)||!!intent.bootstrap!==bootstrap
      ||!isDeepStrictEqual(intent.identity,identity)||sealedProject!==project||!digest(receiptSha256)||!digest(stateSha256)||!digest(handoffSha256))throw Error('delivery seal binding mismatch');
    // The historical state hash is deliberately not compared with current state:
    // later legitimate stages advance it. Exact current attempt/receipt binds it.
    if(hash(receiptBytes)!==receiptSha256||receipt.stage!==stage.id||receipt.role!==stage.role||receipt.attemptId!==attempt
      ||receipt.handoff!==handoffSha256||stage.verdict&&receipt.verdict!=='pass'||!Array.isArray(receipt.changed)
      ||!receipt.reviewedFiles||typeof receipt.reviewedFiles!=='object'||Array.isArray(receipt.reviewedFiles))throw Error('stale delivery receipt');
    if(hash(read(path.join(runDirectory,'handoffs',stage.writes+'.json')).bytes)!==handoffSha256)throw Error('stale delivery handoff');
    if(!Array.isArray(intent.revisions)||!intent.revisions.length)throw Error('missing sealed revisions');
    const revisions=new Map();
    for(const row of intent.revisions){
      relative(row.path);
      if(revisions.has(row.path)||!digest(row.sha256)||!Number.isInteger(row.mode)||row.mode<0||row.mode>0o777)throw Error('invalid sealed revision');
      revisions.set(row.path,row.mode.toString(8)+':'+row.sha256);
      if(row.path!==inbox&&own(receipt.reviewedFiles,row.path)!==revisions.get(row.path))throw Error('historical revision lineage mismatch');
    }
    if(!revisions.has(inbox)||revisions.get(inbox).split(':')[1]!==handoffSha256)throw Error('sealed handoff missing');
    // Check durable reservations too; no unresolved native call may be hidden by
    // a seal. openAttempt hashes call IDs into these exact sibling filenames.
    const entries=fs.readdirSync(directory).sort(),claims=entries.filter(name=>/^[a-f0-9]{64}\.claim\.json$/.test(name));
    if(!claims.length)throw Error('missing delivery call evidence');
    const settled=entries.filter(name=>/^[a-f0-9]{64}\.done\.json$/.test(name));
    if(settled.length!==claims.length)throw Error('unresolved delivery call');
    for(const name of claims){
      const claim=json(path.join(directory,name),true),done=json(path.join(directory,name.replace('.claim.','.done.')),true);
      if(claim.version!==1||done.version!==1||typeof claim.id!=='string'||hash(claim.id)!==name.slice(0,64)||done.id!==claim.id
        ||claim.binding?.agent!==identity.agent||done.effect?.agent!==identity.agent)throw Error('delivery call identity mismatch');
    }
    if(fs.existsSync(path.join(directory,'blocked.json'))||!isDeepStrictEqual(fs.readdirSync(directory).sort(),entries))throw Error('delivery journal changed');
    journals.set(directory,entries);
    for(const file of receipt.changed){
      relative(file);if(file.startsWith('.agent-team/')||!revisions.has(file))throw Error('unsealed contributing revision');
      files.add(file);if(bootstrap)bootstrapFiles.add(file);
      if(stage.role!==config.stages.find(row=>row.id===config.commit.after).role&&(config.roles[stage.role]?.writePaths??[]).some(pattern=>!pattern.startsWith('docs/')))developerFiles.add(file);
    }
    receipts.set(stage.id,receipt);stages.push({stage:stage.id,attempt,identity:{session:identity.session,agent:identity.agent},receiptSha256,sealSha256:hash(read(path.join(directory,'stage-completion.seal.json'),true).bytes)});
  }
  const qa=receipts.get(config.commit.after),security=receipts.get('security-review');
  if(!qa||!security||qa.verdict!=='pass'||security.verdict!=='pass')throw Error('current security and QA required');
  const revisions=[],securityRevisions=[];
  for(const file of [...files].sort()){
    const current=read(path.join(project,file)).revision;
    if(own(qa.reviewedFiles,file)!==current)throw Error('revision changed after QA');
    if((developerFiles.has(file)||bootstrapFiles.has(file))&&own(security.reviewedFiles,file)!==current)throw Error('developer revision changed after security review');
    revisions.push({path:file,revision:current});
    if(developerFiles.has(file)||bootstrapFiles.has(file))securityRevisions.push({path:file,revision:current});
  }
  // Detect changes to every observed regular file, not just the final sources.
  for(const [file,row] of observed)read(file,row.privateFile);
  for(const [directory,entries] of journals){privateDirectory(directory);if(!isDeepStrictEqual(fs.readdirSync(directory).sort(),entries))throw Error('delivery journal changed');}
  if(read(activeFile).bytes.toString().trim()!==run)throw Error('stale delivery ACTIVE');
  const evidence={version:1,project,run,stateSha256:hash(read(stateFile).bytes),approvalSha256,nativeHost:structuredClone(nativeHost),stages,
    contributingStages:stages.filter(row=>receipts.get(row.stage).changed.length).map(row=>row.stage),revisions,
    reviews:{security:{stage:'security-review',revisions:securityRevisions},qa:{stage:config.commit.after,revisions}}};
  const {stateSha256,...authorization}=evidence;
  return {...evidence,evidenceSha256:hash(JSON.stringify(authorization))};
}
