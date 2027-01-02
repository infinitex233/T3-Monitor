import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dataDir } from './measurements.mjs';

const number=v=>typeof v==='number'?v:typeof v==='string' && /^\d+$/.test(v)?Number(v):NaN;
const textDeltas=new Set(['response.output_text.delta','response.function_call_arguments.delta',
  'response.custom_tool_call_input.delta','response.refusal.delta','response.audio_transcript.delta']);
const reasoning=/^response\.reasoning(?:_summary)?(?:_text)?\.delta$/;
const allowed=new Set(['event.name','event.kind','event.timestamp','duration_ms','conversation.id',
  'input_token_count','cached_token_count','output_token_count','status','status_code']);

// Codex emits one SSE completion for the stream and a second usage-bearing
// completion. Ignore the former. Derive first content from delta timestamps,
// never from response.created, output_item.added or the turn timer.
export function streamEvents(store) {
  const active=new Map();
  function accept(r) {
    const a=Object.create(null);
    for (const {key,value} of r.attributes || []) {
      if (allowed.has(key)) a[key]=value?.stringValue ?? value?.intValue ?? value?.doubleValue;
    }
    const id=a['conversation.id'], name=a['event.name'], kind=a['event.kind'];
    const at=Date.parse(a['event.timestamp']);
    if (typeof id!=='string' || !id || id.length>128 || !Number.isFinite(at)) return;
    if (name==='codex.api_request' || name==='codex.websocket_request') {
      const duration=number(a.duration_ms);
      const status=number(a.status_code??a.status);
      active.delete(id);
      if (status>=400 || !Number.isFinite(duration) || duration<0 || duration>3600000) return;
      if (active.size>=1024) active.delete(active.keys().next().value);
      active.set(id,{start:at-Math.round(duration),last:at});
      return;
    }
    if (name!=='codex.sse_event' && name!=='codex.websocket_event') return;
    const state=active.get(id);
    if (!state || at<state.last) return;
    state.last=at;
    if (at-state.start>3600000 || ['response.failed','response.incomplete','error'].includes(kind)) {
      active.delete(id);
    } else if (reasoning.test(kind)) {
      state.think??=at-state.start;
    } else if (textDeltas.has(kind)) {
      state.ttft??=at-state.start;
      state.lastDelta=at;
    } else if (kind==='response.completed' && a.input_token_count!=null) {
      active.delete(id);
      store.record(id,{...state,end:at,flow:state.lastDelta==null?null:state.lastDelta-state.start-state.ttft,
        input:number(a.input_token_count),cache:number(a.cached_token_count??0),output:number(a.output_token_count)});
    }
  }
  return data=>{
    for (const resource of data.resourceLogs || [])
      for (const scope of resource.scopeLogs || [])
        for (const record of scope.logRecords || []) accept(record);
  };
}

export function endpoint() {
  fs.mkdirSync(dataDir,{recursive:true});
  const file=path.join(dataDir,'receiver');
  if (!fs.existsSync(file)) fs.writeFileSync(file,randomBytes(24).toString('hex'),{flag:'wx',mode:0o600});
  const key=fs.readFileSync(file,'utf8').trim();
  if(!/^[a-f0-9]{48}$/.test(key)) throw new Error('Invalid receiver key');
  const port=Number(process.env.T3_MONITOR_PORT || 43187);
  if (!Number.isInteger(port) || port<1 || port>65535) throw new Error('Invalid receiver port');
  return {port,route:'/t3-monitor/'+key+'/v1/logs'};
}

export function listen(store,{port,route}=endpoint(),maintenance) {
  const consume=streamEvents(store);
  const max=8*1024*1024;
  const server=http.createServer({requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
    // Packaged T3 removes its own Origin from main-window HTTP requests.
    // Never grant arbitrary origins access, or treat a missing origin as auth.
    if (maintenance && req.headers.host==='127.0.0.1:'+server.address()?.port &&
        req.url==='/t3-monitor/update' &&
        (req.headers.origin===undefined || req.headers.origin==='t3code://app')) {
      res.setHeader('Access-Control-Allow-Origin','t3code://app');
      res.setHeader('Cache-Control','no-store');
      if (req.method==='OPTIONS') {
        res.writeHead(204,{'Access-Control-Allow-Methods':'POST',
          'Access-Control-Allow-Headers':'X-Monitor-Action, X-Monitor-Token'}).end();
        return;
      }
      const action=req.headers['x-monitor-action'];
      if (req.method==='POST' && (action==='check' || /^install-[a-f0-9]{64}$/.test(action))) {
        req.resume();
        const token=req.headers['x-monitor-token'];
        if (!/^[a-f0-9]{64}$/.test(token) || !/^[a-f0-9]{64}$/.test(maintenance.token) ||
            !timingSafeEqual(Buffer.from(token),Buffer.from(maintenance.token))) {
          res.writeHead(403).end();
          return;
        }
        try {
          const result=await maintenance.request(action);
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result));
        } catch { res.writeHead(500).end(); }
        return;
      }
    }
    if (req.method!=='POST'||req.url!==route||req.headers.origin||
        req.headers.host!=='127.0.0.1:'+server.address()?.port ||
        !/^application\/json\b/i.test(req.headers['content-type']||'')) {
      res.writeHead(404).end();return;
    }
    try {
      const chunks=[];
      let size=0;
      for await (const chunk of req) {
        if ((size+=chunk.length)>max) { res.writeHead(413).end();return; }
        chunks.push(chunk);
      }
      const data=Buffer.concat(chunks);
      const raw=req.headers['content-encoding']==='gzip'?gunzipSync(data,{maxOutputLength:max}):data;
      consume(JSON.parse(raw.toString('utf8')));
      res.writeHead(200,{'Content-Type':'application/json'}).end('{}');
    } catch { res.writeHead(400).end(); }
  });
  return server.listen(port,'127.0.0.1');
}
