// Read-only local projection. No browser credentials, prompts or transcript exports.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { extractModelSteps } from '../trajectory-metrics.mjs';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { getConversationDirs } from './config.mjs';
import { readLocalSqliteTrajectory } from './cli-sqlite-reader.mjs';
import { measurements, hash } from './measurements.mjs';
import { agyRequest, codexReader } from './requests.mjs';

const home = os.homedir();
const user = process.env.T3_USERDATA_DIR || path.join(home,'.t3/userdata');
const codex = process.env.CODEX_HOME || path.join(home,'.codex');
const local = fileURLToPath(new URL('../dist/monitor/local/', import.meta.url));
const db = file => new DatabaseSync(file,{readOnly:true,allowExtension:false});
const stamp = file => {const s=fs.statSync(file,{throwIfNoEntry:false});return s ? s.mtimeMs+':'+s.size : '';};
function readCodex(file, id, readers) {
  const base = path.basename(file);
  if (!base.startsWith('rollout-') || !base.includes(id) ||
      !['sessions','archived_sessions'].some(n=>path.resolve(file).startsWith(path.resolve(codex,n)+path.sep))) return;
  const s = fs.statSync(file,{throwIfNoEntry:false});
  if (!s || s.size > 512*1024*1024) return;
  let state = readers.get(file);
  if (!state || state.size > s.size || state.ino !== s.ino ||
      (s.size===state.size && state.mtime!==s.mtimeMs) || file.endsWith('.zst'))
    state = {size:0,ino:s.ino,tail:Buffer.alloc(0),...codexReader()};
  if (s.size !== state.size) {
    // Chunk large histories. Carry partial UTF-8 lines as bytes, never as
    // slices retaining the entire file. Each full line is consumed once.
    function consume(data) {
      let start=0;
      for (let end; (end=data.indexOf(10,start))>=0; start=end+1) {
        const piece=data.subarray(start,end);
        state.read((state.tail.length ? Buffer.concat([state.tail,piece]) : piece).toString('utf8'));
        state.tail=Buffer.alloc(0);
      }
      if (start<data.length) state.tail=Buffer.concat([state.tail,data.subarray(start)]);
    }
    if (file.endsWith('.zst')) {
      consume(zstdDecompressSync(fs.readFileSync(file),{maxOutputLength:512*1024*1024}));
    } else {
      const fd=fs.openSync(file,'r');
      try {
        const buf=Buffer.allocUnsafe(Math.min(1024*1024,s.size-state.size));
        while(state.size<s.size) {
          const n=fs.readSync(fd,buf,0,Math.min(buf.length,s.size-state.size),state.size);
          if (!n) return;
          consume(buf.subarray(0,n));
          state.size+=n;
        }
      } finally { fs.closeSync(fd); }
    }
    state.mtime=s.mtimeMs;
    state.size=s.size;
  }
  if (!file.endsWith('.zst')) readers.set(file,state);
  return state;
}

const query = `SELECT t.thread_id tid, t.provider_turn_id id, t.status state, t.started_at start,
 t.completed_at finish, p.driver, coalesce(json_extract(t.payload_json,'$.nativeThreadRef.nativeId'),
 json_extract(p.payload_json,'$.nativeThreadRef.nativeId')) session,
 json_extract(t.payload_json,'$.nativeTurnRef.nativeId') turn,
 json_extract(t.payload_json,'$.turnTokenUsage') usage,
 json_extract(t.payload_json,'$.model') model
 FROM orchestration_v2_projection_provider_turns t
 JOIN orchestration_v2_projection_threads h ON h.thread_id=t.thread_id
 JOIN orchestration_v2_projection_provider_threads p ON t.provider_thread_id=p.provider_thread_id
 LEFT JOIN orchestration_v2_projection_run_attempts a ON t.run_attempt_id=a.attempt_id
 LEFT JOIN orchestration_v2_projection_runs r ON r.run_id=a.run_id
 WHERE h.deleted_at IS NULL AND h.archived_at IS NULL AND r.status IS NOT 'rolled_back'
 AND json_extract(t.payload_json,'$.promptDropped') IS NOT 1
 AND json_extract(t.payload_json,'$.turnTokenUsage.localCommand') IS NOT 1
 ORDER BY t.started_at`;

function atomic(file,text) {
  fs.writeFileSync(file+'.tmp',text);
  fs.renameSync(file+'.tmp',file);
}

function readAgy(file) {
  const raw=readLocalSqliteTrajectory(file);
  if (!raw) return [];
  return extractModelSteps(raw.steps,raw.generatorMetadata).map(s=>agyRequest(s,s));
}

function oldRecords(dir,key) {
  try { return JSON.parse(fs.readFileSync(path.join(dir,key+'.json'),'utf8')); }
  catch { return {}; }
}

export function collector(output = local,store=measurements()) {
  const env = fs.readFileSync(path.join(user,'environment-id'),'utf8').trim();
  if (!env) throw new Error('No local environment');
  const dir = path.join(output,hash(env));
  fs.mkdirSync(dir,{recursive:true});
  const last = new Map(), readers=new Map();

  let previous = '', lastSweep=0;
  return function update() {
    const database = db(path.join(user,'statev2.sqlite'));
    let codexDb;
    try {
      const rows = database.prepare(query).all();
      const changed=store.changes();
      const files = new Map(), groups = new Map(), index = Object.create(null);
      try {
        codexDb = db(path.join(codex,'state_5.sqlite'));
        const lookup = codexDb.prepare('SELECT rollout_path file FROM threads WHERE id=?');
        for (const r of rows) if (r.driver==='codex' && r.session && !files.has(r.session)) {
          let file=lookup.get(r.session)?.file;
          // The Windows extended path must use the same key during reads and eviction.
          if (file?.startsWith(path.sep.repeat(2)+'?'+path.sep)) file=file.slice(4);
          files.set(r.session,file);
        }
      } catch {}
      const roots=[...getConversationDirs()].reverse();
      for (const r of rows) {
        if (r.driver!=='antigravity' || !/^[a-f0-9-]{36}$/i.test(r.session) || files.has(r.session)) continue;
        files.set(r.session,roots.map(root=>path.join(root,r.session+'.db')).find(f=>fs.existsSync(f)));
      }
      const stamps=new Map();
      for (const [id,f] of files) {
        if (f) stamps.set(id,stamp(f)+(f.endsWith('.db')?stamp(f+'-wal'):''));
      }
      const native = new Map();
      const stats={threads:0,turns:rows.length,codex:0,agy:0,failed:0};
      for (const row of rows) {
        if (!groups.has(row.tid)) groups.set(row.tid,[]);
        groups.get(row.tid).push(row);
      }
      for (const [tid,turns] of groups) {
        const key = hash(tid);
        const signature = hash(JSON.stringify([2,turns,turns.map(t=>stamps.get(t.session))]));
        const prev = last.get(key);
        const dirty=changed.size && turns.some(r=>r.session && changed.has(hash(r.session)));
        if (prev && prev.signature===signature && !dirty) {
          index[tid]=prev.summary;
          continue;
        }
        const saved=store.load(key);
        if (!prev && !dirty && saved?.signature===signature && !turns.some(t=>t.state==='running')) {
          const records=JSON.parse(saved.records);
          const stepCount=turns.reduce((n,t)=>n+(records[t.id]?.length||1),0);
          const revision=hash(saved.records).slice(0,18);
          const summary={stepCount,revision,native:Object.keys(records).length>0};
          if (summary.native) atomic(path.join(dir,key+'.json'),saved.records);
          index[tid]=summary;
          last.set(key,{signature,summary});
          continue;
        }
        const prior=saved ? JSON.parse(saved.records) : oldRecords(dir,key);
        let steps=0;
        const details = Object.create(null);
        for (const r of turns) {
          let requests=[];
          try {
            if (r.driver==='codex' && files.get(r.session)) {
              if (!native.has(r.session)) native.set(r.session,readCodex(files.get(r.session),r.session,readers));
              requests=native.get(r.session)?.requests(r.turn,r.session,store.match,prior[r.id]) || [];
            } else if (r.driver==='antigravity' && files.get(r.session)) {
              if (!native.has(r.session)) native.set(r.session,readAgy(files.get(r.session)));
              requests=native.get(r.session).filter(s=>s.createdAtMs>=Date.parse(r.start) &&
                (!r.finish || s.createdAtMs<=Date.parse(r.finish)));
            }
          } catch { stats.failed++; }
          const u = r.usage && JSON.parse(r.usage);
          // Preserve verified T3 history when the provider has pruned the source.
          if (!requests.length && u?.usageStatus==='complete' && r.state==='completed' &&
              Array.isArray(prior[r.id]) && prior[r.id].every(s=>s.source==='agy' && r.driver==='antigravity')) {
            requests=prior[r.id].map(s=>agyRequest(s,{...s,maxContextBudgetTokens:s.limitTokens}));
          }
          if (!requests.length && saved && r.driver==='codex' && r.state==='completed' &&
              u?.usageStatus==='complete' && prior[r.id]?.every(s=>s.source==='codex')) requests=prior[r.id];
          // AGY may prune older breakdowns while retaining the generation metadata.
          if (r.driver==='antigravity') requests.forEach((s,i)=>{
            const old=prior[r.id]?.[i];
            if (!s.contextBreakdown && old?.contextBreakdown && s.createdAtMs===old.createdAtMs &&
                s.modelKey===old.modelKey && s.inputTokens===old.inputTokens &&
                s.cacheReadTokens===old.cacheReadTokens && s.outputTokens===old.outputTokens)
              s.contextBreakdown=agyRequest(old,old).contextBreakdown;
          });
          // Native and host accounting are alternatives, never additive.
          const matches = u?.usageStatus !== 'complete' ||
            (requests.reduce((s,x)=>s+x.outputTokens,0)===u.outputTokens &&
             requests.reduce((s,x)=>s+x.inputTokens+x.cacheReadTokens,0)===u.inputTokens);
          if (requests.length && matches) {
            details[r.id]=requests;
            stats[r.driver==='codex'?'codex':'agy']+=requests.length;
            steps+=requests.length;
          } else steps++;
        }
        const json=JSON.stringify(details), revision=hash(json).slice(0,18);
        if (saved?.records!==json || saved.signature!==signature) store.save(key,signature,json);
        if (prev?.summary.revision!==revision && (Object.keys(details).length || prev?.summary.native))
          atomic(path.join(dir,key+'.json'),json);
        const summary={stepCount:steps,revision,native:Object.keys(details).length>0};
        index[tid]=summary;
        last.set(key,{signature,summary});
      }
      for (const file of readers.keys()) if (!rows.some(r=>r.state==='running' && files.get(r.session)===file)) readers.delete(file);
      const json=JSON.stringify(index);
      if (json!==previous) {
        atomic(path.join(dir,'index.json'),json);
        previous=json;
      }
      if (Date.now()-lastSweep>60000) {
        const keep=new Set([...groups.keys()].map(hash));
        for (const file of fs.readdirSync(dir)) if (/^[0-9a-f]{64}\.json$/.test(file) && !keep.has(file.slice(0,-5))) {
          fs.unlinkSync(path.join(dir,file));
          last.delete(file.slice(0,-5));
        }
        store.prune(keep);
        lastSweep=Date.now();
      }
      stats.threads=groups.size;
      return stats;
    } finally { database.close();codexDb?.close(); }
  };
}
