import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { listen } from '../backend/otel.mjs';
import { manifest,updateMonitor } from '../src/upgrade.js';

// Only the same-origin file is synthetic. Exercise the production renderer
// client against a real loopback listener with packaged T3's stripped Origin.
async function bridge(t,request) {
  const token='a'.repeat(64);
  const server=listen({},{port:0,route:'/telemetry'},{token,request});
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const port=server.address().port;
  const real=globalThis.fetch;
  const state={token,reads:0,posts:0};
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if (url.startsWith('/monitor/maintenance.json?')) {
      assert.equal(options.mode,'same-origin');
      assert.equal(options.cache,'no-store');
      state.reads++;
      return Response.json({port,token:state.reads===1?state.token:token});
    }
    assert.equal(url,'http://127.0.0.1:'+port+'/t3-monitor/update');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    state.posts++;
    const result=await real(url,options);
    if (state.dropInstall && options.headers['X-Monitor-Action'].startsWith('install-'))
      throw new TypeError('Connection lost after submitting the request');
    return result;
  });
  return state;
}

test('desktop refreshes a stale capability after owner handoff and reports the version',async t=>{
  const seen=[];
  const latest={status:'upToDateMsg',version:manifest.version};
  const state=await bridge(t,action=>{seen.push(action);return latest;});
  state.token='b'.repeat(64);
  assert.deepEqual(await updateMonitor(new AbortController().signal),latest);
  assert.equal(state.posts,2);
  assert.deepEqual(seen,['check']);
});

test('lost installation response is never replayed',async t=>{
  const seen=[];
  const offer={status:'available',version:'4.5.6',id:'d'.repeat(64)};
  const state=await bridge(t,action=>{
    seen.push(action);
    return action==='check'?offer:{status:'updateReady',version:offer.version};
  });
  state.dropInstall=true;
  const result=await updateMonitor(new AbortController().signal,()=>{});
  assert.equal(result.status,'updateUnconfirmed');
  assert.equal(state.posts,2);
  assert.deepEqual(seen,['check','install-'+offer.id]);
});

test('old offers fail closed and cancellation stops retry during handoff',async t=>{
  const state=await bridge(t,()=>({status:'available',sha:'d'.repeat(40),version:'4.5.6'}));
  assert.equal((await updateMonitor(new AbortController().signal)).status,'updateProtocol');
  assert.equal(state.posts,1);
  const controller=new AbortController();
  t.mock.method(globalThis,'fetch',async()=>{
    setTimeout(()=>controller.abort(),30);
    throw new TypeError('owner restarting');
  });
  await assert.rejects(updateMonitor(controller.signal),{name:'AbortError'});
  assert.equal(globalThis.fetch.mock.callCount(),1);
});
