// Fixed native hook relay. Socket permissions separate native ingestion from
// the synthetic transport UID. This process has no project/authority access.
import net from 'node:net';
let input='';
for await(const chunk of process.stdin){input+=chunk;if(Buffer.byteLength(input)>1048576)throw Error('hook input limit');}
const event=JSON.parse(input);
const result=await new Promise(resolve=>{
  const socket=net.createConnection('/tmp/controller.sock');let raw='',done=false;
  const finish=value=>{if(done)return;done=true;socket.destroy();resolve(value);};
  socket.setTimeout(2500,()=>finish(null));socket.on('error',()=>finish(null));
  socket.on('connect',()=>socket.write(JSON.stringify({kind:'hook',event})+'\n'));
  socket.on('data',chunk=>{raw+=chunk;if(Buffer.byteLength(raw)>65536)return finish(null);if(raw.includes('\n'))try{finish(JSON.parse(raw.split('\n')[0]));}catch{finish(null);}});
  socket.on('end',()=>finish(null));
});
if(result?.allow===true)process.stdout.write('{}');
else{
  process.stdout.write(JSON.stringify(event.hook_event_name==='PreToolUse'?{hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:result?.reason||'Required protected controller unavailable'}}:{decision:'block',reason:result?.reason||'Required protected controller unavailable'}));
  process.exitCode=2;
}
