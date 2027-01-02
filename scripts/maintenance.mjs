import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';

// Only the lease owner publishes a capability, after binding the loopback
// listener. It is a local same-origin asset, never part of a release or bundle.
export function createMaintenance(root,resources) {
  const token=randomBytes(32).toString('hex');
  const file=path.join(root,'dist','monitor','maintenance.json');
  let worker,expiry,inFlight,closed=false;
  function publish(port) {
    if (closed || !fs.existsSync(path.join(root,'dist','.t3-monitor'))) return;
    if (fs.lstatSync(path.join(root,'dist')).isSymbolicLink()) throw new Error('Invalid frontend directory');
    const dir=path.dirname(file);
    fs.mkdirSync(dir,{recursive:true});
    if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Invalid monitor directory');
    const temp=file+'.'+randomBytes(8).toString('hex');
    try {
      fs.writeFileSync(temp,JSON.stringify({port,token}),{flag:'wx',mode:0o600});
      fs.renameSync(temp,file);
    } finally { fs.rmSync(temp,{force:true}); }
  }
  function discard() {
    clearTimeout(expiry);
    const old=worker;
    worker=undefined;
    return old?.terminate();
  }
  async function dispatch(action) {
    clearTimeout(expiry);
    if (action==='check') {
      await discard();
      worker=new Worker(new URL('./update-worker.mjs',import.meta.url),{workerData:{root,resources}});
    }
    const current=worker;
    if (!current) return {status:'updateRetry'};
    const result=await new Promise((resolve,reject)=>{
      const done=value=>{
        current.off('exit',failed);
        resolve(value);
      };
      const failed=()=>reject(new Error('Update worker exited'));
      if (action==='check') {
        current.once('error',error=>console.error('Update worker:',error.code || error.name));
        current.once('exit',()=>{ if (worker===current) worker=undefined; });
      }
      current.once('exit',failed);
      current.once('message',done);
      current.postMessage(action);
    });
    if (action==='check' && result.status==='available') {
      expiry=setTimeout(discard,60000);
    } else await discard();
    return result;
  }
  return {
    token,publish,
    get busy() { return !!inFlight; },
    async request(action) {
      if (closed || inFlight) return {status:'updateBusy'};
      try {
        inFlight=dispatch(action);
        return await inFlight;
      } catch {
        await discard();
        return {status:action==='check'?'updateRetry':'updateUnconfirmed'};
      } finally { inFlight=undefined; }
    },
    async close() {
      closed=true;
      await inFlight?.catch(()=>{});
      await discard();
      try {
        if (JSON.parse(fs.readFileSync(file,'utf8')).token===token) fs.unlinkSync(file);
      } catch { /* A rebuild may already have replaced the directory. */ }
    },
  };
}
