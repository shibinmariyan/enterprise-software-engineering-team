import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {readProtected,providerSettings,createProviderBroker,readModelCatalog} from '../skills/smsai/scripts/controller-provider.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'smsai-provider-'));
const input=(name,data)=>{const file=path.join(dir,name);fs.writeFileSync(file,data,{mode:0o600});return file;};
test('protected input refuses public, linked, oversized and malformed UTF8 files',()=>{
 const file=input('private','safe');assert.equal(readProtected(file,4),'safe');assert.throws(()=>readProtected(file,3),/bounded|bound/);
 fs.chmodSync(file,0o644);assert.throws(()=>readProtected(file),/private/);fs.chmodSync(file,0o600);
 fs.linkSync(file,path.join(dir,'hard'));assert.throws(()=>readProtected(file),/single-link/);
 assert.throws(()=>readProtected(input('utf8',Buffer.from([0xc3,0x28]))),/encoded data/);
 fs.symlinkSync('/etc/passwd',path.join(dir,'symbolic'));assert.throws(()=>readProtected(path.join(dir,'symbolic')),/canonical/);
});
test('endpoint and catalog are explicit parent pins',()=>{
 for(const endpoint of ['http://example.com/v1/responses','https://user:password@example.com/v1/responses','https://example.com/v1/responses?token=x','https://example.com/v1/responses#x'])assert.throws(()=>providerSettings({endpoint}),/HTTPS/);
 assert.equal(providerSettings({endpoint:'https://example.com/v1/responses'}).allowLoopbackTest,false);
 const catalog=input('catalog',JSON.stringify({models:[{slug:'actual'}]}));assert.equal(JSON.parse(readModelCatalog(catalog,{opus:'actual',sonnet:'actual'})).models[0].slug,'actual');assert.throws(()=>readModelCatalog(catalog,{opus:'invented'}),/explicitly contain/);
});
test('fixed broker pins endpoint/model, retains credentials in parent, refuses redirect/body corruption and cancels',async()=>{
 let calls=0,behavior='ok';const secret='private-test-token';
 const server=http.createServer(async(req,res)=>{calls++;assert.equal(req.headers.authorization,'Bearer '+secret);let raw='';for await(const chunk of req)raw+=chunk;assert.equal(JSON.parse(raw).model,'actual');
 if(behavior==='stall')return;if(behavior==='redirect'){res.writeHead(302,{location:'/elsewhere'});return res.end();}res.writeHead(200,{'content-type':'text/event-stream'});res.end(behavior==='bad'?Buffer.from([0xc3,0x28]):'data: safe\n\n');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const abort=new AbortController();
 const broker=createProviderBroker({provider:{endpoint:`http://127.0.0.1:${server.address().port}/v1/responses`,allowLoopbackTest:true,credentialFile:input('token',secret),timeoutMs:200},models:{opus:'actual',sonnet:'actual'},signal:abort.signal});
 const body=JSON.stringify({model:'actual',stream:true,input:[]});
 try{await assert.rejects(broker.request(JSON.stringify({model:'other',stream:true,input:[]})),/model/);assert.equal(calls,0);assert.deepEqual(await broker.request(body),{body:'data: safe\n\n'});
 for(const value of ['redirect','bad']){behavior=value;await assert.rejects(broker.request(body),error=>error.message==='protected provider request failed'&&!error.message.includes(secret));}
 behavior='stall';const pending=broker.request(body);abort.abort();await assert.rejects(pending,/failed/);await assert.rejects(broker.request(body),/lifecycle/);
 }finally{broker.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
