// This adapter stays mounted in ChatView. Only Monitor's module graph changes,
// so the host's hook order, editor, draft and active request remain untouched.
import * as initial from './host.js';
export {watchThreads} from './host.js';

let runtime=initial;
const listeners=new Set();
const currentRuntime=()=>runtime;
function subscribeRuntime(listener) {
  listeners.add(listener);
  return ()=>listeners.delete(listener);
}

function activate(next) {
  // React reads these exports on its next render, outside the rollback below.
  const required=[next.attach,next.watchThreads,next.onUpgrade,next.subscribe,next.queryKey,
    next.usageRequest,next.acceptUsage,next.combineUsage,next.telemetryStore?.getState,
    next.telemetryStore?.subscribe,next.uiStore?.getState,next.uiStore?.setState];
  if (next===runtime || required.some(fn=>typeof fn!=='function'))
    throw new Error('Incompatible monitor runtime');
  const previous=runtime;
  next.uiStore.setState({activeView:previous.uiStore.getState().activeView},{sync:true});
  next.onUpgrade(activate);
  runtime=next;
  try {
    for (const refresh of listeners) refresh();
  } catch (error) {
    runtime=previous;
    for (const refresh of listeners) refresh();
    throw error;
  }
}
initial.onUpgrade(activate);

export function attach(root) {
  let dispose=runtime.attach(root);
  const off=subscribeRuntime(()=>{
    // The new overlay reads the old panel's open state before disposing it.
    const old=dispose;
    dispose=runtime.attach(root);
    old();
  });
  return ()=>{off();dispose();};
}

// The host supplies its own React instance, query hook and server atoms. No
// extra socket, credentials or polling of provider files are required.
export function useT3Monitor(React, useQuery, server, snapshot) {
  const {root, environmentId, threadId, projection, thread, context} = snapshot;
  const latest = React.useRef(snapshot);
  React.useLayoutEffect(() => { latest.current = snapshot; });
  const runtime = React.useSyncExternalStore(subscribeRuntime, currentRuntime);
  const {subscribe, queryKey, telemetryStore, usageRequest, acceptUsage, combineUsage} = runtime;
  const key = React.useSyncExternalStore(subscribe, queryKey);
  const [tick, setTick] = React.useState(0);
  const request = React.useMemo(() => root && key && environmentId
    ? usageRequest(telemetryStore.getState()) : null, [runtime, root, key, environmentId, tick]);
  const atoms = React.useMemo(() => {
    if (!request || typeof server?.usageSummary!=='function') return [];
    try { return request.inputs.map(input=>server.usageSummary({environmentId,input})); }
    catch { return []; }
  }, [request,environmentId]);
  // Keep hook order fixed. Whole days plus up to two 24 h slices per edge.
  const a=useQuery(atoms[0]??null), b=useQuery(atoms[1]??null), c=useQuery(atoms[2]??null);
  const d=useQuery(atoms[3]??null), e=useQuery(atoms[4]??null);

  React.useLayoutEffect(() => {
    if (!root) return;
    try { return attach(root); }
    catch (error) { console.error('T3 Monitor mount failed', error); }
  }, [root]);
  React.useLayoutEffect(() => {
    if (!root) return;
    try { return runtime.watchThreads(latest); }
    catch (error) { console.warn('T3 Monitor thread API unavailable', error); }
  }, [runtime, root, environmentId, threadId, thread?.id]);
  React.useLayoutEffect(() => {
    if (root) latest.update?.();
  }, [root, projection, thread, context]);
  React.useEffect(() => {
    if (request) acceptUsage(environmentId,request,combineUsage([a,b,c,d,e].slice(0,atoms.length)));
  }, [request,environmentId,atoms,a.data,a.error,a.isPending,b.data,b.error,b.isPending,
    c.data,c.error,c.isPending,d.data,d.error,d.isPending,e.data,e.error,e.isPending]);
  React.useEffect(() => {
    if (!root) return;
    const refresh = () => {
      if (!request) latest.update?.();
      setTick(n => n+1);
    };
    const off = telemetryStore.subscribe(s => s.refresh, refresh, {immediate:false});
    const id = request && setInterval(() => { if (!document.hidden) refresh(); }, 60000);
    return () => { off(); clearInterval(id); };
  }, [runtime, root, request]);
}
