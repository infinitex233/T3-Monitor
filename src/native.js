// The desktop build exposes read-only, environment-scoped numeric snapshots as local assets.
// Remote environments and profiles without the collector keep using T3 projections.
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}

export function nativeHistory(environmentId, ids, changed) {
  const cache=new Map();
  const controller=new AbortController();
  let index={},base,loading=false,timer,previous='';
  async function get(file, revision=Date.now()) {
    const response=await fetch(new URL(base+file+'.json?revision='+encodeURIComponent(revision),import.meta.url),{
      cache:'no-store',signal:controller.signal,credentials:'same-origin'});
    if (!response.ok) throw new Error('Local measurements unavailable');
    return response.text();
  }
  async function sync() {
    if (loading || document.hidden || controller.signal.aborted) return;
    loading=true;
    clearTimeout(timer);
    let delay=4000;
    try {
      base ??= '../../monitor/local/'+await digest(environmentId)+'/';
      const text=await get('index');
      let dirty=false;
      if (text!==previous) {
        const next=JSON.parse(text);
        if (!next || typeof next!=='object') return;
        index=next;
        for (const [id,item] of cache)
          if (!index[id]?.native || index[id].revision!==item.rev) cache.delete(id);
        if (controller.signal.aborted) return;
        changed(index);
        previous=text;
      }
      for (const id of new Set(ids().filter(Boolean))) {
        const info=index[id];
        if (!info?.native) { if (cache.delete(id)) dirty=true;continue; }
        if (cache.get(id)?.rev===info.revision) continue;
        try {
          const records=JSON.parse(await get(await digest(id),info.revision));
          if (!records || typeof records!=='object' || Object.values(records).some(rows=>!Array.isArray(rows))) continue;
          cache.set(id,{rev:info.revision,records});
          while (cache.size>12) cache.delete(cache.keys().next().value);
          dirty=true;
        } catch { /* Retry just this file on the next normal tick. */ }
      }
      if (dirty && !controller.signal.aborted) changed(index);
    } catch { delay=30000; }
    finally {
      loading=false;
      if (!controller.signal.aborted) timer=setTimeout(sync,delay);
    }
  }
  document.addEventListener('visibilitychange',sync,{signal:controller.signal});
  return {sync,records:id=>cache.get(id)?.records,dispose(){controller.abort();clearTimeout(timer);cache.clear();}};
}
