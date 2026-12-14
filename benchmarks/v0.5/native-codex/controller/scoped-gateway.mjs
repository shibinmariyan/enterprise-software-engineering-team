// Private gateway proxy: controller performs the scoped replacement; no local effects.
import fs from 'node:fs';
import net from 'node:net';
import readline from 'node:readline';
const ask = request => new Promise(resolve => {
  const socket = net.createConnection('/tmp/controller.sock');
  let raw=''; let done=false;
  const finish=value=>{if(done)return;done=true;socket.destroy();resolve(value);};
  socket.setTimeout(request.name==='controlled_test'?30000:3000,()=>finish({allow:false,reason:'controller timeout'}));
  socket.on('error',()=>finish({allow:false,reason:'controller unavailable'}));
  socket.on('connect',()=>socket.write(JSON.stringify(request)+'\n'));
  socket.on('data',chunk=>{raw+=chunk; if(raw.includes('\n')){try{finish(JSON.parse(raw.split('\n')[0]));}catch{finish({allow:false,reason:'invalid controller reply'});}}});
  socket.on('end',()=>finish({allow:false,reason:'controller disconnected'}));
});
for await(const line of readline.createInterface({input:process.stdin})){
  const request=JSON.parse(line);
  fs.appendFileSync('/tmp/native-evidence/mcp.jsonl',JSON.stringify(request)+'\n');
  if(request.id===undefined)continue;
  let result;
  if(request.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'synthetic-gated-gateway',version:'0.0.0'}};
  else if(request.method==='ping')result={};
  else if(request.method==='tools/list')result={tools:[{name:'controlled',description:'Create or replace an assigned file through the controller using its expected revision (absent for creation)',inputSchema:{type:'object',properties:{path:{type:'string'},expectedSha256:{type:'string'},content:{type:'string'}},required:['path','expectedSha256','content'],additionalProperties:false}},{name:'controlled_read',description:'Read an explicitly assigned source revision through the controller',inputSchema:{type:'object',properties:{path:{type:'string'},expectedSha256:{type:'string'}},required:['path','expectedSha256'],additionalProperties:false}},{name:'controlled_test',description:'Run one controller-assigned test job',inputSchema:{type:'object',properties:{job:{type:'string'}},required:['job'],additionalProperties:false}}]};
  else if(request.method==='tools/call'){
    const verdict=await ask(request.params);
    if(verdict.allow){
      result={content:[{type:'text',text:['controlled_read','controlled_test'].includes(request.params.name)?verdict.content:'replacement-applied'}]};
    }else result={isError:true,content:[{type:'text',text:'controller denied: '+verdict.reason}]};
  }else{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32601,message:'Method not found'}})+'\n');continue;}
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n');
}
