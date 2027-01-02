import manifest from '../package.json' with {type:'json'};
export {manifest};

let activate;
export function onUpgrade(callback) { activate=callback; }

const validVersion=value=>typeof value==='string' && /^\d+\.\d+\.\d+$/.test(value);
const hex=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const options={credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'};

function backoff(signal,delay) {
  return new Promise((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);reject(signal.reason);};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},delay);
    signal.addEventListener('abort',abort,{once:true});
  });
}

async function request(action,signal) {
  const checking=action==='check';
  // Re-read the owner's capability after a handoff or rebuild. Never replay
  // an install when the connection was lost after submitting it.
  for (let attempt=0; ;attempt++) {
    signal.throwIfAborted();
    let sent=false;
    let failure='updateUnavailable';
    try {
      const local=await fetch('/monitor/maintenance.json?t='+Date.now(),{
        ...options,mode:'same-origin',signal:AbortSignal.any([signal,AbortSignal.timeout(3500)]),
      });
      if (!local.ok) throw new Error();
      const {port,token}=await local.json();
      if (!Number.isInteger(port) || port<1 || port>65535 || !hex(token))
        return {status:'updateProtocol'};
      signal.throwIfAborted();
      sent=true;
      const response=await fetch('http://127.0.0.1:'+port+'/t3-monitor/update',{
        ...options,method:'POST',headers:{'X-Monitor-Action':action,'X-Monitor-Token':token},
        signal:AbortSignal.any([signal,AbortSignal.timeout(checking?90000:180000)]),
      });
      if (response.status===403) {
        failure='updateDenied';
        throw new Error();
      }
      if (response.status===404) return {status:'updateProtocol'};
      if (!response.ok) {
        failure=checking?'updateRetry':'updateUnconfirmed';
        throw new Error();
      }
      failure=checking?'updateProtocol':'updateUnconfirmed';
      const result=await response.json();
      signal.throwIfAborted();
      if (typeof result?.status!=='string' ||
          (['available','upToDateMsg','updateReady'].includes(result.status) && !validVersion(result.version)) ||
          (result.status==='available' && (!checking || !hex(result.id))))
        return {status:'updateProtocol'};
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (sent && !checking) return {status:failure==='updateDenied'?failure:'updateUnconfirmed'};
      if (error.name==='TimeoutError') return {status:'updateTimeout'};
      // A standby owner checks its lease every 1.5 s. An external rebuild
      // can leave the local asset absent until the next 3.5 s collector tick.
      const delays=failure==='updateUnavailable' ? [400,1300,2000] : [400];
      if (attempt>=delays.length || failure==='updateProtocol') return {status:failure};
      await backoff(signal,delays[attempt]);
    }
  }
}

export async function updateMonitor(signal,progress) {
  let result=await request('check',signal);
  signal.throwIfAborted();
  if (result.status==='available') {
    progress('downloadingVersion',result.version);
    result=await request('install-'+result.id,signal);
    signal.throwIfAborted();
  }
  if (result.status==='updateReady' ||
      (result.status==='upToDateMsg' && result.version!==manifest.version)) {
    progress('applyingVersion',result.version);
    try { await applyBuild(result.version,signal); }
    catch {
      signal.throwIfAborted();
      return {status:'updateReady'};
    }
    return;
  }
  return result;
}

// Only load a fresh local build. The release API never supplies a module URL.
export async function applyBuild(version,signal) {
  signal?.throwIfAborted();
  const timeout=AbortSignal.timeout(10000);
  const response=await fetch('/monitor/package.json?build='+Date.now(),{
    cache:'no-store',redirect:'error',signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
  });
  if (!response.ok) throw new Error('Monitor build unavailable');
  const build=await response.json();
  signal?.throwIfAborted();
  if (!/^monitor-[a-z0-9]+$/.test(build.bundle) || build.version!==version ||
      build.bundle===manifest.bundle || !activate) throw new Error('Monitor build mismatch');
  const next=await import('/'+build.bundle+'/src/host.js');
  // Dynamic imports cannot be aborted. Discard a late module after navigation.
  signal?.throwIfAborted();
  if (next.manifest?.version!==version || next.manifest.bundle!==build.bundle)
    throw new Error('Stale monitor module');
  activate(next);
  next.uiStore.setState({installedVersion:version},{sync:true});
}
