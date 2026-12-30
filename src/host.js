import { nativeHistory } from './native.js';
import { mountWindowOverlay } from './components/layout/WindowOverlayShell.js';
import { telemetryStore, acceptThread, acceptUsage } from './store/telemetryStore.js';
import { getVisibleMonitorView, uiStore } from './store/uiStore.js';
import { threadDirectory, usageRequest, combineUsage } from './telemetry.js';
import styles from '../styles.js';

function subscribe(listener) {
  const unbind = [uiStore, telemetryStore].map(store =>
    store.subscribe(queryKey, listener, {immediate:false}));
  return () => unbind.forEach(dispose => dispose());
}
function queryKey() {
  if (getVisibleMonitorView() !== 'consumption') return '';
  const s = telemetryStore.getState();
  return [s.selectedTimeRange, s.customStartMs, s.customEndMs].join('/');
}

export function attach(root) {
  let current, handle;
  function sync() {
    const next = root.querySelector('[data-t3-monitor-slot]');
    if (next === current) return;
    handle?.dispose();
    current = next;
    if (next) {
      next.style.cssText = 'display:flex;position:relative;flex:0 0 0;width:0;height:0;overflow:visible';
      next.style.alignItems = 'center';
      next.style.minWidth = '0';
      handle = mountWindowOverlay(next, styles);
    }
  }
  sync();
  const observer = new MutationObserver(() => {
    if (!current || !root.contains(current)) sync();
  });
  observer.observe(root, {childList:true, subtree:true});
  return () => { observer.disconnect(); handle?.dispose(); };
}

// The host supplies its own React instance, query hook and server atoms. No
// extra socket, credentials or polling of provider files are required.
export function useT3Monitor(React, useQuery, server, snapshot) {
  const {root, environmentId, threadId, projection, thread, context} = snapshot;
  const latest = React.useRef(snapshot);
  React.useLayoutEffect(() => { latest.current = snapshot; });
  const key = React.useSyncExternalStore(subscribe, queryKey);
  const [tick, setTick] = React.useState(0);
  const request = React.useMemo(() => root && key && environmentId
    ? usageRequest(telemetryStore.getState()) : null, [root, key, environmentId, tick]);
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
    try { return watchThreads(latest); }
    catch (error) { console.warn('T3 Monitor thread API unavailable', error); }
  }, [root, environmentId, threadId, thread?.id]);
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
  }, [root, request]);
}

// ChatView uses a quiet outline. Subscribe to the actual projection independently,
// so a stream tick never forces a React re-render of the entire chat.
export function watchThreads(ref) {
  const {registry, details, shells, environmentId, threadId, thread} = ref.current;
  const route = thread?.id || threadId;
  const list = shells.environmentThreadsAtom(environmentId);
  let directory, currentRows, timer, disposed = false, summaries = {};
  let selected = '', dropDetail = () => {};
  let activeAtom, selectedAtom;
  const native = nativeHistory(environmentId,()=>[route,selected],next=>{
    summaries=next;
    directory=null;
    schedule();
  });
  const atomFor = id => details.threadAtom({environmentId, threadId:id});
  function render() {
    if (disposed) return;
    clearTimeout(timer);
    timer = null;
    try {
      const snapshot = ref.current;
      const rows = registry.get(list);
      if (rows !== currentRows || !directory) {
        currentRows = rows;
        directory = threadDirectory(rows || [], summaries);
      }
      const id = telemetryStore.getState().selectedConversationId;
      const choice = id !== route && directory.has(id) ? id : '';
      if (choice !== selected) {
        dropDetail();
        selected = choice;
        native.sync();
        selectedAtom = selected && atomFor(selected);
        dropDetail = selectedAtom ? registry.subscribe(selectedAtom, schedule) : () => {};
      }
      const projection = activeAtom && registry.get(activeAtom)?.projection;
      acceptThread({...snapshot, directory, requests:native.records(route), projection:projection || snapshot.projection,
        selected: selected && {threadId:selected, requests:native.records(selected),thread:{...directory.get(selected),id:selected},
          projection:registry.get(selectedAtom)?.projection}});
    } catch (error) { console.error('T3 Monitor thread update failed', error); }
  }
  function schedule() {
    if (!disposed && !timer && !document.hidden) timer = setTimeout(render, 200);
  }
  if (route && ref.current.projection) activeAtom = atomFor(route);
  let offActive = activeAtom ? registry.subscribe(activeAtom, schedule) : null;
  // Long-running tools can be silent past the lifetime of a speed sample.
  const expiry = setInterval(() => {
    const current = telemetryStore.getState().telemetry?.activeConversation;
    if (current?.isRunning && (current.latestTokPerSec || current.lastKnownTokPerSec)) schedule();
  }, 10000);
  const offList = registry.subscribe(list, schedule);
  const offChoice = telemetryStore.subscribe(s => [s.selectedConversationId, s.refresh], ()=>{schedule();native.sync();}, {immediate:false});
  document.addEventListener('visibilitychange', schedule);
  ref.update = () => {
    if (!offActive && route && ref.current.projection) {
      activeAtom = atomFor(route);
      offActive = registry.subscribe(activeAtom, schedule);
    }
    schedule();
  };
  render();
  native.sync();
  return () => {
    disposed = true;
    native.dispose();
    clearInterval(expiry);
    clearTimeout(timer);
    offList(); offActive?.(); offChoice(); dropDetail();
    document.removeEventListener('visibilitychange', schedule);
    ref.update = null;
  };
}
