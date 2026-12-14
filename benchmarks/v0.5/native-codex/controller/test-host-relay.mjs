// Offline fixture only: root controller exchanges protected files with the host.
// The native UID cannot read/write these files and never receives Docker access.
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
export function hostTestRuntime({assignment,stateFile,approvalFile}) {
  return {async execute({snapshot,command,image,timeoutMs,maxOutputBytes,assertCurrent}) {
    if(assertCurrent()!==true)throw Error('stale test transport assignment');
    const nonce=randomUUID(),file='/tmp/authority/test-request.json';
    const temporary=file+'.'+nonce;
    try{fs.writeFileSync(temporary,JSON.stringify({nonce,snapshot,command,image,timeoutMs,maxOutputBytes,assignment,stateFile,approvalFile}),{flag:'wx',mode:0o600});fs.linkSync(temporary,file);}
    finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
    const deadline=Date.now()+25000;
    while(Date.now()<deadline){
      if(fs.existsSync('/tmp/authority/test-response.json')){
        const response=JSON.parse(fs.readFileSync('/tmp/authority/test-response.json'));
        if(response.nonce!==nonce||assertCurrent()!==true)throw Error('test transport response mismatch');
        if(response.error)throw Error('host test execution failed');
        return response.result;
      }
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error('host test transport deadline');
  }};
}
