// Trusted, bounded child of the controller. It receives no project bytes and
// cannot settle native claims. IPC disconnect is an ownership-loss signal;
// no PID polling or process-name matching is used.
import fs from 'node:fs';
import path from 'node:path';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(import.meta.url);

export async function startTestCleanupSupervisor({directory,dockerSocket}) {
  const child=fork(file,[directory,dockerSocket],{detached:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
  let exited=false;
  const exit=new Promise(resolve=>{child.once('exit',(code,signal)=>{exited=true;resolve({code,signal});});child.once('error',()=>resolve({code:null,signal:null}));});
  const waitExit=milliseconds=>new Promise(resolve=>{
    const timer=setTimeout(()=>{child.kill('SIGKILL');resolve({code:null,signal:'supervisor-timeout'});},milliseconds);
    exit.then(result=>{clearTimeout(timer);resolve(result);});
  });
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('test cleanup supervisor startup timeout')),3000);
      const finish=callback=>value=>{clearTimeout(timer);callback(value);};
      child.once('message',finish(value=>value?.ready===true?resolve():reject(Error('invalid test cleanup supervisor acknowledgement'))));
      child.once('error',finish(reject));
      child.once('exit',finish(()=>reject(Error('test cleanup supervisor exited before acknowledgement'))));
    });
  } catch(error) {if(child.connected)child.disconnect();await waitExit(1000);throw error;}
  return async cleanupVerified=>{
    if(!exited&&child.connected){
      if(cleanupVerified)child.send({release:true},()=>{if(child.connected)child.disconnect();});
      else child.disconnect();
    }
    // Reconciliation performs at most three bounded Docker commands. Never
    // let a wedged trusted child turn cleanup failure into an infinite wait.
    const result=await waitExit(cleanupVerified?3000:35000);
    return result.code===0&&result.signal===null;
  };
}

if(process.argv[1]===file){
  const [directory,dockerSocket]=process.argv.slice(2);
  const stat=fs.lstatSync(directory);
  if(!process.send||!path.isAbsolute(directory)||fs.realpathSync(directory)!==directory
    ||!stat.isDirectory()||stat.uid!==process.geteuid()||(stat.mode&0o077))throw Error('unsafe test supervisor authority');
  let released=false;
  process.on('message',message=>{if(message?.release===true)released=true;});
  process.once('disconnect',async()=>{
    let result;
    try {
      if(released){
        const cleanup=JSON.parse(fs.readFileSync(path.join(directory,'cleanup.json'),'utf8'));
        if(cleanup.cleanupVerified!==true)throw Error('cleanup acknowledgement missing');
        result={version:1,reason:'controller-released',cleanupVerified:true};
      }else{
        const {reconcileTestContainer}=await import('./controller-test.mjs');
        result={version:1,reason:'controller-disconnected',...await reconcileTestContainer({directory,dockerSocket})};
      }
    }catch(error){result={version:1,reason:'recovery-failed',cleanupVerified:false,error:error.message};}
    const temporary=path.join(directory,'supervisor.pending');
    const fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
    try{fs.writeFileSync(fd,JSON.stringify(result)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    fs.linkSync(temporary,path.join(directory,'supervisor.json'));fs.unlinkSync(temporary);
    const parent=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY);
    try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
    process.exitCode=result.cleanupVerified?0:1;
  });
  process.send({ready:true});
}
