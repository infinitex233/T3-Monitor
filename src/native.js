// The desktop build exposes read-only, environment-scoped numeric snapshots as local assets.
// Remote environments and profiles without the collector keep using T3 projections.
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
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
