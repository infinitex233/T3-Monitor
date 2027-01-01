import { turnMatchKeys } from '../shared/reconcile.mjs';

// The desktop build exposes read-only, environment-scoped numeric snapshots as local assets.
// Remote environments and profiles without the collector keep using T3 projections.
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}

// A new attempt can arrive while the original is already off the host's page.
// Check only unfamiliar IDs, once per immutable ledger. Until the browser has
// compared their digests, keep them out of the bill and retain live subscriptions.
export function retryMatcher(changed) {
  const ledgers=new WeakMap();
  return function match(host,local) {
    if (!local?.length || !host?.providerTurns) return host;
    let index=ledgers.get(local);
    if (!index) {
      const known=new Set(),keys=new Map(),withSession=new Set();
      for (const t of local) {
        known.add(t.id);
        for (const id of t.duplicateIds || []) known.add(id);
        const id=t.ledgerId ?? t.id;
        for (const key of t.matchKeys || []) {
          // Never arbitrarily choose between distinct sessions on one provider.
          keys.set(key,keys.has(key) && keys.get(key)!==id ? null : id);
          if (t.matchKeys.length>1) withSession.add(key);
        }
      }
      index={known,keys,withSession,lookups:new Map(),sessions:new Map()};
      ledgers.set(local,index);
    }
    if (!index.keys.size) return host;
    const sessions=new Map(host.providerThreads?.map?.(t=>[t.id,t.nativeThreadRef?.nativeId]));
    const providerTurns=[];
    let retryPending=false;
    for (const t of host.providerTurns) {
      const session=t.nativeThreadRef?.nativeId || sessions.get(t.providerThreadId);
      if (index.known.has(t.id)) {
        // Keep confirmed ownership across pages, only for this ledger's lifetime.
        if (session) index.sessions.set(t.id,session);
        providerTurns.push(t);
        continue;
      }
      const candidates=turnMatchKeys(host.thread.id,t.providerThreadId,session,t.nativeTurnRef?.nativeId);
      if (!candidates.length) { providerTurns.push(t);continue; }
      const key=JSON.stringify(candidates);
      if (!index.lookups.has(key)) {
        index.lookups.set(key,undefined);
        Promise.all(candidates.map(digest)).then(([primary,fallback])=>{
          // When both sides know the native session, a conflicting session
          // cannot be overridden by the weaker provider-thread identity.
          const match=index.keys.get(primary) ?? (fallback && !index.withSession.has(fallback)
            ? index.keys.get(fallback) : null);
          index.lookups.set(key,match ?? null);
          changed();
        }).catch(()=>{ /* Keep uncertain totals hidden until the collector catches up. */ });
      }
      const ledgerId=index.lookups.get(key);
      if (ledgerId===undefined) retryPending=true;
      else providerTurns.push(ledgerId ? {...t,ledgerId} : t);
    }
    return {...host,providerTurns,retryPending,ledgerSessions:index.sessions};
  };
}

export function nativeHistory(environmentId, ids, changed) {
  let cache=new Map(),checked=new Set();
  const controller=new AbortController();
  let index={},base,loading=false,timer,previous='',pending=false;
  const available=info=>info?.native || info?.ledger || info?.child;
  async function get(file, revision=Date.now()) {
    const response=await fetch(new URL(base+file+'.json?revision='+encodeURIComponent(revision),import.meta.url),{
      cache:'no-store',signal:controller.signal,credentials:'same-origin'});
    if (!response.ok) throw new Error('Local measurements unavailable');
    return response.text();
  }
  async function sync() {
    if (document.hidden || controller.signal.aborted) return;
    if (loading) { pending=true;return; }
    loading=true;
    clearTimeout(timer);
    let delay=4000;
    const wanted=new Set(ids().filter(Boolean));
    let dirty=wanted.size!==checked.size || [...wanted].some(id=>!checked.has(id));
    try {
      base ??= '../../monitor/local/'+await digest(environmentId)+'/';
      const text=await get('index');
      if (text!==previous) {
        const next=JSON.parse(text);
        if (!next || typeof next!=='object') return;
        index=next;
        dirty=true;
        previous=text;
      }
      // Publish the index and the active family's records together. Evicting
      // by size made large families refetch each other's records indefinitely.
      const nextCache=new Map();
      for (const id of wanted) {
        if (controller.signal.aborted) return;
        const info=index[id];
        if (!available(info)) continue;
        const item=cache.get(id);
        if (item && item.rev===info.revision) { nextCache.set(id,item);continue; }
        try {
          const records=JSON.parse(await get(await digest(id),info.revision));
          if (!records || typeof records!=='object' || Object.values(records).some(rows=>!Array.isArray(rows))) continue;
          nextCache.set(id,{rev:info.revision,records});
          dirty=true;
        } catch { /* Retry just this file on the next normal tick. */ }
      }
      if (!controller.signal.aborted) cache=nextCache;
    } catch {
      for (const id of cache.keys()) if (!wanted.has(id)) cache.delete(id);
      delay=30000;
    }
    finally {
      loading=false;
      if (!controller.signal.aborted) {
        checked=wanted;
        timer=setTimeout(sync,pending?0:delay);
        if (dirty) changed(index);
      }
      pending=false;
    }
  }
  document.addEventListener('visibilitychange',sync,{signal:controller.signal});
  return {sync,checked:id=>checked.has(id),records:id=>cache.get(id)?.records,
    dispose(){controller.abort();clearTimeout(timer);cache.clear();checked.clear();}};
}
