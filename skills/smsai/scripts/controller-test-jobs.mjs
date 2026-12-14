// Protected assignment defines jobs; native callers select only a job ID.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {prepareTestSnapshot,runIsolatedTest} from './controller-test.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
const jobId=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);

export function assignedTestJobs(assignment) {
  const jobs=assignment.testJobs===undefined?[]:assignment.testJobs;
  if(!Array.isArray(jobs)||jobs.length>32)throw Error('invalid assigned test jobs');
  const seen=new Set();
  for(const job of jobs){
    if(!job||Object.keys(job).sort().join(',')!=='command,id,image,maxOutputBytes,timeoutMs'
      ||!jobId(job.id)||seen.has(job.id)||!/^sha256:[a-f0-9]{64}$/.test(job.image)
      ||!Array.isArray(job.command)||!job.command.length||job.command.length>128
      ||job.command.some(arg=>typeof arg!=='string'||arg.includes('\0')||arg.length>8192)
      ||!job.command[0]||job.command[0].startsWith('-')
      ||!Number.isInteger(job.timeoutMs)||job.timeoutMs<100||job.timeoutMs>300000
      ||!Number.isInteger(job.maxOutputBytes)||job.maxOutputBytes<1024||job.maxOutputBytes>1048576)throw Error('invalid assigned test job');
    seen.add(job.id);
  }
  return structuredClone(jobs);
}

export function createTestJobs({project,assignment,jobs,guard,checkState,actor,canonical,block,runtime={},testAssignment=()=>assignment}) {
  const definitions=new Map(jobs.map(job=>[job.id,job])),records=[],used=new Set();
  const executor=runtime.execute??runIsolatedTest;
  const current=()=>{checkState();return true;};
  const snapshotFor=(event,permission)=>prepareTestSnapshot({project,assignment:testAssignment(),assertCurrent:current,
    canonicalRead:item=>permission?canonical(event,item,'PreToolUse','Read'):true});
  const unchanged=row=>isDeepStrictEqual(snapshotFor(row.event,false).map(({path,sha256})=>({path,sha256})),row.manifest);
  const view=row=>({call:row.call,agent:row.agent,job:row.job,manifest:row.manifest,result:row.result,
    resultSha256:row.resultSha256,nativeCompletion:row.nativeCompletion});
  return {
    get records(){return structuredClone(records.map(view));},
    async run(args,event){
      actor(event);checkState();
      if(!args||Object.keys(args).join(',')!=='job'||!definitions.has(args.job))throw Error('outside assigned test job');
      if(used.has(event.tool_use_id))throw Error('replayed native test call');
      if(!guard.ready())throw Error('prior native completion missing');
      const job=definitions.get(args.job);
      // Canonical adapter translates the trusted argv to its Bash policy input.
      if(canonical(event,{command:job.command},'PreToolUse','Bash')!==true)throw Error('test policy acknowledgement missing');
      const snapshot=snapshotFor(event,true),manifest=snapshot.map(({path,sha256})=>({path,sha256}));
      const row={call:event.tool_use_id,agent:event.agent_id,job:job.id,manifest,event:structuredClone(event)};
      used.add(row.call);
      guard.claim(row.call,{operation:'test',agent:row.agent,job:job.id,manifest,commandSha256:hash(JSON.stringify(job.command)),image:job.image});
      records.push(row);
      try{
        row.result=await executor({snapshot,command:[...job.command],image:job.image,timeoutMs:job.timeoutMs,
          maxOutputBytes:job.maxOutputBytes,dockerSocket:runtime.dockerSocket,journalDirectory:guard.directory,assertCurrent:current});
        if(!row.result||!isDeepStrictEqual(row.result.manifest,manifest)||!isDeepStrictEqual(row.result.command,job.command)
          ||row.result.image!==job.image||!unchanged(row))throw Error('test result or source revision mismatch');
        // An unresolved workload is an attempt failure, not a retriable test
        // assertion failure. A later passing job must never hide its cleanup.
        if(row.result.cleanupVerified!==true||row.result.assignmentCurrent!==true
          ||typeof row.result.output!=='string'||typeof row.result.passed!=='boolean'
          ||!(row.result.code===null||Number.isInteger(row.result.code)&&row.result.code>=0)
          ||!(row.result.signal===null||typeof row.result.signal==='string')
          ||!(row.result.failure===null||typeof row.result.failure==='string')
          ||row.result.passed!==(row.result.code===0&&row.result.signal===null&&row.result.failure===null))throw Error('test execution or cleanup unresolved');
        if(canonical(event,{command:job.command},'PostToolUse','Bash')!==true)throw Error('test completion policy acknowledgement missing');
        row.response=JSON.stringify(row.result);row.resultSha256=hash(row.response);
        return row.response;
      }catch(error){block(error.message);throw error;}
    },
    acknowledge(event){
      const row=records.find(item=>item.call===event.tool_use_id);
      try{
        actor(event);checkState();
        const response=event.tool_response;
        if(!row||!row.response||row.nativeCompletion||!isDeepStrictEqual(event.tool_input,{job:row.job})
          ||response?.isError===true||response?.content?.length!==1||response.content[0].type!=='text'
          ||response.content[0].text!==row.response||!unchanged(row))throw Error('native test completion missing, failed or mismatched');
        row.nativeCompletion='acknowledged';
        // Output stays in the returned result; the protected journal retains only
        // job/revision/result digests and status, not arbitrary application output.
        guard.settle(row.call,{operation:'test',agent:row.agent,job:row.job,manifest:row.manifest,
          resultSha256:row.resultSha256,passed:row.result.passed===true});
      }catch(error){block(error.message);throw error;}
    },
    ready(){
      return [...definitions.keys()].every(id=>{
        const row=records.findLast(item=>item.job===id);
        return row?.nativeCompletion==='acknowledged'&&row.result.passed===true&&unchanged(row);
      });
    },
  };
}
