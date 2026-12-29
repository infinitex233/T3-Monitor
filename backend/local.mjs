// Read-only local projection. No HTTP listener, browser credentials, prompts or transcript exports.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { magpieIndex } from './magpie.mjs';
import { agyRequest, codexReader } from './requests.mjs';

const home = os.homedir();
const user = process.env.T3_USERDATA_DIR || path.join(home,'.t3/userdata');
const codex = process.env.CODEX_HOME || path.join(home,'.codex');
const ledger = path.join(process.env.USAGE_MONITOR_DATA_DIR ||
  path.join(home,'.gemini/antigravity/sidecar_data/agy-monitor/panel/data'),'trajectory_store.sqlite');
const hash = value => createHash('sha256').update(value).digest('hex');
const local = fileURLToPath(new URL('../dist/monitor/local/', import.meta.url));
const db = file => new DatabaseSync(file,{readOnly:true,allowExtension:false});
const stamp = file => {const s=fs.statSync(file,{throwIfNoEntry:false});return s ? s.mtimeMs+':'+s.size : '';};
const readers = new Map();

function readCodex(file, id) {
  if (file.startsWith(path.sep.repeat(2)+"?"+path.sep)) file=file.slice(4);
  const base = path.basename(file);
  if (!base.startsWith('rollout-') || !base.includes(id) ||
      !['sessions','archived_sessions'].some(n=>path.resolve(file).startsWith(path.resolve(codex,n)+path.sep))) return;
  const s = fs.statSync(file,{throwIfNoEntry:false});
  if (!s || s.size > 512*1024*1024) return;
  let state = readers.get(file);
  if (!state || state.size > s.size || state.ino !== s.ino || file.endsWith('.zst'))
    state = {size:0,ino:s.ino,tail:'',...codexReader()};
  if (s.size !== state.size) {
    let data;
    if (file.endsWith('.zst')) data = zstdDecompressSync(fs.readFileSync(file),{maxOutputLength:512*1024*1024});
    else {
      const fd = fs.openSync(file,'r');
      try {
        data = Buffer.alloc(s.size-state.size);
        const n = fs.readSync(fd,data,0,data.length,state.size);
        if (n !== data.length) return;
      } finally { fs.closeSync(fd); }
    }
    const lines = (state.tail+data.toString('utf8')).split('\n');
    state.tail = lines.pop();
    for (const line of lines) state.read(line);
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

export function collector(output = local) {
  const env = fs.readFileSync(path.join(user,'environment-id'),'utf8').trim();
  if (!env) throw new Error('No local environment');
  const dir = path.join(output,hash(env));
  fs.mkdirSync(dir,{recursive:true});
  const last = new Map();
  const magpie=magpieIndex();
  let previous = '', lastLedger, lastSweep=0;
  return function update() {
    const database = db(path.join(user,'statev2.sqlite'));
    let codexDb,agyDb;
    try {
      const ledgerStamp = stamp(ledger)+stamp(ledger+'-wal');
      const rows = database.prepare(query).all();
      const changed=magpie.refresh();
      const files = new Map(), groups = new Map(), index = Object.create(null);
      try {
        codexDb = db(path.join(codex,'state_5.sqlite'));
        const lookup = codexDb.prepare('SELECT rollout_path file FROM threads WHERE id=?');
        for (const r of rows) if (r.driver==='codex' && r.session && !files.has(r.session))
          files.set(r.session,lookup.get(r.session)?.file);
      } catch {}
      let agy;
      try {
        agyDb = db(ledger);
        agy = agyDb.prepare('SELECT accounting_json, detail_json FROM steps WHERE cascade_id=? ORDER BY pos');
      } catch {}
      const native = new Map();
      const stats={threads:0,turns:rows.length,codex:0,agy:0,failed:0};
      for (const row of rows) {
        if (!groups.has(row.tid)) groups.set(row.tid,[]);
        groups.get(row.tid).push(row);
      }
      for (const [tid,turns] of groups) {
        const active = turns.some(r=>r.state==='running');
        const key = hash(tid);
        const signature = hash(JSON.stringify(turns));
        const prev = last.get(key);
        if (prev && !active && prev.signature===signature && !turns.some(r=>changed.has(r.session)) &&
            !(lastLedger!==ledgerStamp && turns.some(r=>r.driver==='antigravity'))) {
          index[tid]=prev.summary;
          continue;
        }
        let steps=0;
        const details = Object.create(null);
        for (const r of turns) {
          let requests=[];
          try {
            if (r.driver==='codex' && files.get(r.session)) {
              if (!native.has(r.session)) native.set(r.session,readCodex(files.get(r.session),r.session));
              requests=native.get(r.session)?.requests(r.turn,r.session,magpie.match) || [];
            } else if (r.driver==='antigravity' && r.session && agy) {
              if (!native.has(r.session)) native.set(r.session,agy.all(r.session).map(x=>agyRequest(JSON.parse(x.accounting_json),JSON.parse(x.detail_json || '{}'))));
              requests=native.get(r.session).filter(s=>s.createdAtMs>=Date.parse(r.start) &&
                (!r.finish || s.createdAtMs<=Date.parse(r.finish)));
            }
          } catch { stats.failed++; }
          const u = r.usage && JSON.parse(r.usage);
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
        lastSweep=Date.now();
      }
      lastLedger=ledgerStamp;
      stats.threads=groups.size;
      return stats;
    } finally { database.close();codexDb?.close();agyDb?.close(); }
  };
}
