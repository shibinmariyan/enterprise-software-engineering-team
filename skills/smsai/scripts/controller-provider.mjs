// Fixed parent-owned Responses broker and credential-free isolated transport.
// No provider credentials, endpoint selection or arbitrary transport code enters Docker.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
export function readProtected(file,max=1048576){
  if(typeof file!=='string'||!path.isAbsolute(file)||fs.realpathSync(file)!==file)throw Error('protected input must be canonical');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.uid!==process.geteuid()||(s.mode&0o077)||s.size>max)throw Error('protected input must be private owned single-link bounded regular file');const buffer=Buffer.alloc(max+1);let size=0;while(size<buffer.length){const n=fs.readSync(fd,buffer,size,buffer.length-size,null);if(!n)break;size+=n;}if(size>max)throw Error('protected input bound');return new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,size));}finally{fs.closeSync(fd);}
}
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));
export function providerSettings(config){
  if(!exact(config,['endpoint','credentialFile','timeoutMs','allowLoopbackTest']))throw Error('invalid protected provider config');
  const url=new URL(config.endpoint),loopback=config.allowLoopbackTest===true&&url.protocol==='http:'&&url.hostname==='127.0.0.1';
  if((url.protocol!=='https:'&&!loopback)||url.username||url.password||url.search||url.hash||!url.pathname.endsWith('/responses')||url.pathname.includes('//'))throw Error('provider endpoint must be exact HTTPS Responses URL');
  if(config.allowLoopbackTest!==undefined&&config.allowLoopbackTest!==true)throw Error('invalid loopback test flag');
  const timeoutMs=config.timeoutMs??15000;if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000)throw Error('invalid provider timeout');
  return {endpoint:url.href,credentialFile:config.credentialFile,timeoutMs,allowLoopbackTest:loopback};
}
export function loadProtectedStageConfig(file){
  const value=JSON.parse(readProtected(file));
  if(!exact(value,['version','project','authority','deliveryAuthority','assignmentFile','approvalFile','environment','models','modelCatalogFile','task','provider','timeoutMs'])||value.version!==1)throw Error('invalid protected stage config');
  if(!exact(value.models,['opus','sonnet'])||!['opus','sonnet'].every(tier=>typeof value.models[tier]==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.models[tier])&&value.models[tier]!=='inherit'))throw Error('explicit protected model map required');
  if(typeof value.task!=='string'||!value.task.trim()||Buffer.byteLength(value.task)>32768)throw Error('bounded trusted task required');
  const inside=(base,target)=>typeof target==='string'&&(target===base||target.startsWith(base+path.sep));
  for(const input of [file,value.assignmentFile,value.modelCatalogFile,value.provider?.credentialFile])if(inside(value.project,input)||Object.values(value.environment??{}).some(dir=>inside(dir,input)))throw Error('protected input must remain outside snapshots');
  const assignment=JSON.parse(readProtected(value.assignmentFile));providerSettings(value.provider);readModelCatalog(value.modelCatalogFile,value.models);
  return {...value,assignment};
}
export function readModelCatalog(file,models){
  const text=readProtected(file),catalog=JSON.parse(text);
  if(!Array.isArray(catalog.models)||catalog.models.length>32||new Set(catalog.models.map(row=>row.slug)).size!==catalog.models.length||!Object.values(models).every(model=>catalog.models.some(row=>row.slug===model)))throw Error('protected native catalog must explicitly contain configured models');
  return text;
}
export function createProviderBroker({provider,models,signal}){
  const settings=providerSettings(provider),token=readProtected(settings.credentialFile,4096).trim();
  if(!token||/[\r\n\x00-\x20\x7f]/.test(token))throw Error('invalid protected provider credential');
  const allowed=new Set(Object.values(models)),pending=new Set();let closed=false,count=0;
  return {
    publicSettings:{endpoint:settings.endpoint,timeoutMs:settings.timeoutMs,allowLoopbackTest:settings.allowLoopbackTest},
    async request(body){
      if(closed||signal?.aborted||pending.size>=2||++count>32)throw Error('provider request lifecycle refused');
      if(typeof body!=='string'||Buffer.byteLength(body)>1048576)throw Error('provider request bound');
      let parsed;try{parsed=JSON.parse(body);}catch{throw Error('invalid provider request');}
      if(!allowed.has(parsed.model)||parsed.stream!==true||!Array.isArray(parsed.input))throw Error('provider model or request refused');
      const controller=new AbortController(),abort=()=>controller.abort();pending.add(controller);signal?.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(abort,settings.timeoutMs);
      try{
        const response=await fetch(settings.endpoint,{method:'POST',redirect:'error',signal:controller.signal,headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json','Accept':'text/event-stream'},body});
        if(response.status!==200||!response.headers.get('content-type')?.startsWith('text/event-stream')){await response.body?.cancel();throw Error('provider response refused');}
        const chunks=[];let size=0;
        for await(const chunk of response.body){size+=chunk.length;if(size>1048576){controller.abort();throw Error('provider response bound');}chunks.push(Buffer.from(chunk));}
        return {body:new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))};
      }catch{throw Error('protected provider request failed');}
      finally{clearTimeout(timer);pending.delete(controller);signal?.removeEventListener('abort',abort);}
    },
    close(){closed=true;for(const controller of pending)controller.abort();},
  };
}
// This fixed proxy has its own UID. It sees only native requests and Responses
// bytes, never the provider token, host endpoint or canonical ingestion socket.
async function workerProxy(){
  if(process.getuid()!==65533)throw Error('invalid proxy identity');
  const ipc=new net.Socket({fd:3}),pending=new Map();let next=0;
  readline.createInterface({input:ipc}).on('line',line=>{
    try{if(Buffer.byteLength(line)>2097152)throw Error('proxy frame bound');const frame=JSON.parse(line),entry=pending.get(frame.id);if(!entry)throw Error('unmatched proxy frame');pending.delete(frame.id);clearTimeout(entry.timer);frame.allow===true?entry.resolve(frame.result):entry.reject(Error('parent refused'));}catch{ipc.destroy();}
  });
  ipc.on('error',()=>{});ipc.on('close',()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('parent unavailable'));}pending.clear();server.close();});
  const server=http.createServer(async(req,res)=>{
    try{
      if(req.method!=='POST'||req.url!=='/v1/responses'||pending.size>=2)throw Error('unsupported native provider request');
      const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>1048576)throw Error('request bound');chunks.push(Buffer.from(chunk));}const body=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
      const id=++next,result=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('provider timeout'));},32000);pending.set(id,{resolve,reject,timer});ipc.write(JSON.stringify({id,body})+'\n');});
      res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(result.body);
    }catch{res.writeHead(503);res.end('protected provider unavailable');}
  });
  server.requestTimeout=35000;server.headersTimeout=5000;server.listen(8123,'127.0.0.1',()=>process.stdout.write('READY\n'));
}
if(process.argv[2]==='--worker-proxy'&&process.argv[1]&&fs.realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await workerProxy();
