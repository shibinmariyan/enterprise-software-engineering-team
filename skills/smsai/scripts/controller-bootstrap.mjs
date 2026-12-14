// Explicit preapproval planning contract. A protected native stage seal records
// these revisions; later delivery must bind them to the real plan approval and
// both final reviews. This does not grant code-writing or delivery authority.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {assignmentFiles} from './controller-scope.mjs';
const config=JSON.parse(fs.readFileSync(new URL('./run-config.json',import.meta.url)));
const hash=value=>createHash('sha256').update(value).digest('hex');
function readApproval(file){
  if(typeof file!=='string'||!path.isAbsolute(file)||path.normalize(file)!==file||fs.realpathSync(path.dirname(file))!==path.dirname(file))throw Error('unsafe approval parent');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||stat.size>1048576)throw Error('unsafe approval file');
    // Bound the read itself as well as the initial size check against growth.
    const bytes=Buffer.alloc(1048577);let size=0,count;
    while(size<bytes.length&&(count=fs.readSync(fd,bytes,size,bytes.length-size,null))>0)size+=count;
    if(size>1048576)throw Error('unsafe approval file');
    return bytes.subarray(0,size);
  }finally{fs.closeSync(fd);}
}
export function isBootstrapAssignment(assignment){
  if(assignment?.bootstrap!==true)return false;
  const index=config.stages.findIndex(stage=>stage.id===assignment.stage&&stage.role===assignment.role);
  const gate=config.stages.findIndex(stage=>stage.gateAfter==='plan');
  if(index<0||gate<0||index>gate||assignment.approvalSha256!==undefined||assignment.approvedFiles!==undefined
    ||assignment.testJobs?.length||assignmentFiles(assignment).some(file=>!file.path.startsWith('docs/')))
    throw Error('invalid preapproval planning assignment');
  return true;
}
export function checkControlledApproval(state,assignment,approvalFile){
  if(isBootstrapAssignment(assignment)){
    if(state.approvedFiles!==undefined||typeof approvalFile!=='string')throw Error('bootstrap approval boundary changed');
    try{fs.lstatSync(approvalFile);}catch(error){if(error.code==='ENOENT')return;throw error;}
    throw Error('bootstrap approval already exists');
  }
  if(hash(readApproval(approvalFile))!==assignment.approvalSha256||!isDeepStrictEqual(state.approvedFiles,assignment.approvedFiles))throw Error('approval changed');
}
// read() must be the delivery verifier's tracked, no-follow evidence reader.
export function verifyBootstrapApproval({runDirectory,approval,read,changed}){
  const gate=config.gates.plan,upTo=config.stages.findIndex(stage=>stage.gateAfter==='plan'),work={};
  for(const stage of config.stages.slice(0,upTo+1)){
    const file=runDirectory+'/receipts/'+stage.id+'.json';
    if(!fs.existsSync(file))continue;
    const receipt=JSON.parse(read(file).bytes);
    if(!Array.isArray(receipt.changed))throw Error('invalid bootstrap receipt');
    for(const file of receipt.changed){
      if(typeof file!=='string'||!file.startsWith('docs/')||file.includes('\\')||file.split('/').some(part=>['.','..'].includes(part)))throw Error('invalid bootstrap approval path');
      work[file]=hash(read(changed(file)).bytes);
    }
  }
  const artifact=hash(read(runDirectory+'/'+gate.artifact).bytes),workSha256=hash(JSON.stringify(work));
  if(approval?.gate!=='plan'||!Array.isArray(approval.approvals)||new Set(approval.approvals.filter(row=>typeof row?.by==='string'&&row.by.trim()&&row.sha===artifact&&row.work===workSha256).map(row=>row.by)).size<gate.approvals)
    throw Error('bootstrap files not covered by current plan approval');
}
