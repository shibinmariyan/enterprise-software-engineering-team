// Fixed stdio MCP gateway. It never reads or writes the exported project.
import readline from 'node:readline';
import net from 'node:net';
const controlled=process.argv.slice(2).join(',')==='--controlled';
const ask=request=>new Promise(resolve=>{
  const socket=net.createConnection('/tmp/controller.sock');let raw='',done=false;
  const finish=value=>{if(done)return;done=true;socket.destroy();resolve(value);};
  socket.setTimeout(controlled&&request.name==='controlled_test'?370000:3000,()=>finish({allow:false,reason:'controller timeout'}));socket.on('error',()=>finish({allow:false,reason:'controller unavailable'}));
  socket.on('connect',()=>socket.write(JSON.stringify(request)+'\n'));
  socket.on('data',chunk=>{raw+=chunk;if(Buffer.byteLength(raw)>2097152)return finish({allow:false,reason:'controller output limit'});if(raw.includes('\n'))try{finish(JSON.parse(raw.split('\n')[0]));}catch{finish({allow:false,reason:'invalid controller reply'});}});
  socket.on('end',()=>finish({allow:false,reason:'controller disconnected'}));
});
for await(const line of readline.createInterface({input:process.stdin})){
  if(Buffer.byteLength(line)>1048576)throw Error('gateway input limit');
  const request=JSON.parse(line);if(request.id===undefined)continue;let result;
  if(request.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'smsai-protected-synthetic-gateway',version:'0.4.0'}};
  else if(request.method==='ping')result={};
  else if(request.method==='tools/list')result={tools:[{name:'controlled',description:'Replace one explicitly assigned file at its exact revision',inputSchema:{type:'object',properties:{path:{type:'string'},expectedSha256:{type:'string'},content:{type:'string'}},required:['path','expectedSha256','content'],additionalProperties:false}},{name:'controlled_read',description:'Read one explicitly assigned revision',inputSchema:{type:'object',properties:{path:{type:'string'},expectedSha256:{type:'string'}},required:['path','expectedSha256'],additionalProperties:false}},...(controlled?[{name:'controlled_test',description:'Run one parent-assigned isolated test job',inputSchema:{type:'object',properties:{job:{type:'string'}},required:['job'],additionalProperties:false}}]:[])]};
  else if(request.method==='tools/call'){
    const verdict=await ask(request.params);
    result=verdict.allow===true?{content:[{type:'text',text:['controlled_read','controlled_test'].includes(request.params.name)?verdict.content:'replacement-applied'}]}:{isError:true,content:[{type:'text',text:'controller denied: '+verdict.reason}]};
  }else{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32601,message:'Method not found'}})+'\n');continue;}
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n');
}
