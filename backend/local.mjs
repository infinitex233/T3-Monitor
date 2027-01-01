// Read-only local projection. No browser credentials, prompts or transcript exports.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { getConversationDirs } from './config.mjs';
import { readLocalSqliteTrajectory } from './cli-sqlite-reader.mjs';
import { measurements, hash } from './measurements.mjs';
import { agyRequest, agyRequests, codexReader } from './requests.mjs';
import { importedThreads, claudeFiles, claudeReader, claudeRows, codexPath, usageArchive, matchesHostUsage } from './history.mjs';
import { reconciles, distinctTurns, turnMatchKeys, providerSessions } from '../shared/reconcile.mjs';
import { runEffort } from '../shared/model-identity.mjs';

const home = os.homedir();
const user = process.env.T3_USERDATA_DIR || path.join(home,'.t3/userdata');
const codex = process.env.CODEX_HOME || path.join(home,'.codex');
const local = fileURLToPath(new URL('../dist/monitor/local/', import.meta.url));
const db = file => new DatabaseSync(file,{readOnly:true,allowExtension:false});
const stamp = file => {const s=fs.statSync(file,{throwIfNoEntry:false});return s ? s.mtimeMs+':'+s.size : '';};
function readLog(file, factory, readers) {
  const s = fs.statSync(file,{throwIfNoEntry:false});
  if (!s || s.size > 512*1024*1024) return;
  let state = readers.get(file);
  if (!state || state.size > s.size || state.ino !== s.ino ||
      (s.size===state.size && state.mtime!==s.mtimeMs) || file.endsWith('.zst'))
    state = {size:0,ino:s.ino,tail:Buffer.alloc(0),...factory()};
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

const query = (hasLineage,hasRuns) => `SELECT t.thread_id tid, t.provider_turn_id id, t.status state, t.started_at start,
 t.completed_at finish, p.driver, coalesce(json_extract(t.payload_json,'$.nativeThreadRef.nativeId'),
 json_extract(p.payload_json,'$.nativeThreadRef.nativeId')) session,
 json_extract(t.payload_json,'$.nativeTurnRef.nativeId') turn,
 json_extract(t.payload_json,'$.turnTokenUsage') usage,
 json_extract(t.payload_json,'$.model') model,
 t.provider_thread_id providerThreadId, t.run_attempt_id attemptId, a.run_id runId,
 ${hasLineage ? "json_extract(h.payload_json,'$.activeProviderThreadId')" : 'NULL'} activeProviderThreadId,
 ${hasRuns ? `json_extract(r.payload_json,'$.delegatedTaskId') taskId,
   json_extract(r.payload_json,'$.ordinal') runOrdinal,
   json_extract(r.payload_json,'$.modelSelection.model') selectedModel,
   json_extract(r.payload_json,'$.modelSelection.options') runOptions,` : ''}
 json_extract(t.payload_json,'$.tokenUsage') turnContext,
 ${hasLineage ? `(json_extract(h.payload_json,'$.lineage.relationshipToParent')='subagent'
   AND coalesce(json_extract(h.payload_json,'$.lineage.sideChat'),0)=0)` : 'NULL'} child,
 ${hasLineage ? `CASE WHEN t.provider_thread_id=json_extract(h.payload_json,'$.activeProviderThreadId')
   THEN json_extract(p.payload_json,'$.contextUsage') END` : 'NULL'} providerContext,
 (r.status IS 'rolled_back' OR json_extract(t.payload_json,'$.promptDropped') IS 1
   OR json_extract(t.payload_json,'$.turnTokenUsage.localCommand') IS 1) excluded
 FROM orchestration_v2_projection_provider_turns t
 JOIN orchestration_v2_projection_threads h ON h.thread_id=t.thread_id
 JOIN orchestration_v2_projection_provider_threads p ON t.provider_thread_id=p.provider_thread_id
 LEFT JOIN orchestration_v2_projection_run_attempts a ON t.run_attempt_id=a.attempt_id
 LEFT JOIN orchestration_v2_projection_runs r ON r.run_id=a.run_id
 WHERE h.deleted_at IS NULL AND h.archived_at IS NULL
 ORDER BY t.started_at`;

function atomic(file,text) {
  fs.writeFileSync(file+'.tmp',text);
  fs.renameSync(file+'.tmp',file);
}

function readAgy(file) {
  const raw=readLocalSqliteTrajectory(file);
  if (!raw) return [];
  return agyRequests(raw.steps,raw.generatorMetadata);
}

function oldRecords(dir,key) {
  try { return JSON.parse(fs.readFileSync(path.join(dir,key+'.json'),'utf8')); }
  catch { return {}; }
}

// ChatView pages the parent too. Keep a local ledger of T3 turn IDs and
// counters so a partial projection can still join every verified request.
function turnLedger(turns) {
  const counters = value => {
    const result={};
    for (const k of ['inputTokens','cachedInputTokens','outputTokens','reasoningTokens',
      'cacheCreationTokens','usedTokens','maxTokens']) {
      if (Number.isSafeInteger(value?.[k]) && value[k]>=0) result[k]=value[k];
    }
    return result;
  };
  const active=turns.findLast(t=>!t.imported && t.providerThreadId===t.activeProviderThreadId);
  // Retain each attempt's own counters and ownership. Only the winner has
  // request rows, but a later rollback may select an older attempt instead.
  return turns.filter(t=>!t.imported).flatMap(t=>[t,...(t.aliases || [])]).map((t,i)=>{
    const usage=JSON.parse(t.usage || '{}');
    const models=Array.isArray(usage?.models) ? usage.models : [];
    const model=models.length>1?'—':t.model || models[0];
    // These are T3 projection IDs, never native provider/session references.
    const selectedModel=typeof t.selectedModel==='string' ? t.selectedModel : undefined;
    return {id:t.id,startedAt:t.start,completedAt:t.finish,status:t.state,
      providerThreadId:t.providerThreadId,activeProviderThreadId:i===0 ? t.activeProviderThreadId : undefined,
      contextResetAt:i===0 ? t.contextResetAt : undefined,
      runAttemptId:t.attemptId,runId:t.runId,delegatedTaskId:t.taskId ?? undefined,
      runOrdinal:t.runOrdinal,selectedModel,effort:t.effort,
      model:typeof model==='string' ? model : undefined,
      ledgerId:t.ledgerId,
      matchKeys:turnMatchKeys(t.tid,t.providerThreadId,t.session,t.turn).map(hash),
      tokenUsage:counters(JSON.parse(t.turnContext || '{}')),
      providerContext:active && (t.ledgerId ?? t.id)===active.id && t.providerThreadId===active.providerThreadId &&
        t.providerContext ? counters(JSON.parse(t.providerContext)) : undefined,
      turnTokenUsage:{...counters(usage),multiModel:models.length>1 || undefined,
        usageStatus:usage?.usageStatus==='complete'?'complete':'partial'}};
  });
}

function summarize(turns,records,json,count=turns.find(t=>t.imported)?.legacyTurns) {
  const stepCount=turns.reduce((n,t)=>n+(records[t.id]?.length||(t.imported?0:1)),0)||null;
  const legacyTurns=!stepCount && Number.isSafeInteger(count) && count>0 ? count : undefined;
  return {stepCount,legacyTurns,revision:hash(json).slice(0,18),
    native:turns.some(t=>records[t.id]?.length>0),child:turns.some(t=>t.child) || undefined,
    ledger:records.$turns?.length ? true : undefined};
}

export function collector(output = local,store=measurements()) {
  const env = fs.readFileSync(path.join(user,'environment-id'),'utf8').trim();
  if (!env) throw new Error('No local environment');
  const dir = path.join(output,hash(env));
  fs.mkdirSync(dir,{recursive:true});
  const last = new Map(), readers=new Map();
  const archive=usageArchive(user);

  let previous = '', lastSweep=0;
  return function update() {
    const database = db(path.join(user,'statev2.sqlite'));
    let codexDb;
    try {
      // Even an excluded attempt closes the preceding transcript window.
      // Repeated references to the same native turn share its end boundary.
      const hasPayload=table=>database.prepare('PRAGMA table_info(orchestration_v2_projection_'+table+')')
        .all().some(column=>column.name==='payload_json');
      const raw=database.prepare(query(hasPayload('threads'),hasPayload('runs'))).all(),nextClaude=new Map();
      const reset=hasPayload('turn_items') && database.prepare(`SELECT
        coalesce(json_extract(payload_json,'$.completedAt'),updated_at) stamp
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id=? AND type IN ('compaction','context_compaction') AND status='completed'
        AND (provider_thread_id=? OR provider_thread_id IS NULL) ORDER BY ordinal DESC LIMIT 1`);
      for (const row of raw) {
        if (row.runOptions) {
          try { row.effort=runEffort({options:JSON.parse(row.runOptions)}) || undefined; }
          catch { /* A malformed option is not a measurement. */ }
        }
        delete row.runOptions;
      }
      for (let i=raw.length-1;i>=0;i--) {
        const r=raw[i];
        if (r.driver!=='claudeAgent' || !r.session) continue;
        const next=nextClaude.get(r.session);
        if (next) r.historyUntil=r.turn && r.turn===next.turn ? next.historyUntil : next.start;
        nextClaude.set(r.session,r);
      }
      const eligible=raw.filter(r=>!r.excluded);
      const sessions=providerSessions(eligible,r=>r.session);
      const nativeKey=r=>{
        const session=r.session || sessions.get(r.providerThreadId);
        return r.turn && (session || r.providerThreadId) &&
          JSON.stringify([r.tid,r.driver,session?'session':'provider',session || r.providerThreadId,r.turn]);
      };
      // Keep the original ID for identical references. A later final bill
      // must also win after the host has paged both attempts out of view.
      const rows=distinctTurns(eligible,nativeKey,(next,prior)=>next.usage!==prior.usage &&
        JSON.parse(next.usage || '{}')?.usageStatus==='complete');
      if (rows.length!==eligible.length) {
        // A retry may be the only reference visible on the current page.
        // Link aliases by T3 ID without sending native identities to the UI.
        const canonical=new Map(rows.map(r=>[nativeKey(r),r]));
        for (const r of eligible) {
          const key=nativeKey(r),keep=key && canonical.get(key);
          if (keep && keep!==r) (keep.aliases??=[]).push({...r,ledgerId:keep.id});
        }
      }
      try { rows.push(...importedThreads(database,rows)); }
      catch (error) { console.warn('Legacy history unavailable',error.code); }
      const versions=store.versions();
      const files = new Map(), groups = new Map(), index = Object.create(null);
      try {
        codexDb = db(path.join(codex,'state_5.sqlite'));
        const lookup = codexDb.prepare('SELECT rollout_path file,tokens_used tokens FROM threads WHERE id=?');
        for (const r of rows) if (r.driver==='codex' && r.session && (!files.has(r.session)||r.imported)) {
          const info=lookup.get(r.session);
          if (r.imported) r.expected=info?.tokens;
          files.set(r.session,codexPath(info?.file,r.session,codex));
        }
      } catch {}
      let archived=new Map();
      const missing=new Set(rows.filter(r=>r.imported && r.session && r.driver==='codex').map(r=>r.session));
      if (rows.some(r=>r.driver==='claudeAgent')) {
        try {
          const transcripts=claudeFiles();
          for (const r of rows) if (r.driver==='claudeAgent' && r.session) {
            if (transcripts.has(r.session)) files.set(r.session,transcripts.get(r.session));
            else missing.add(r.session);
          }
        } catch (error) { console.warn('Claude history unavailable',error.code); }
      }
      try { archived=archive(missing); }
      catch (error) { console.warn('Usage history unavailable',error.code); }
      const roots=[...getConversationDirs()].reverse();
      for (const r of rows) {
        if (r.driver!=='antigravity' || !/^[a-f0-9-]{36}$/i.test(r.session) || files.has(r.session)) continue;
        files.set(r.session,roots.map(root=>path.join(root,r.session+'.db')).find(f=>fs.existsSync(f)));
      }
      const stamps=new Map();
      for (const [session,records] of archived) stamps.set(session,hash(JSON.stringify(records)));
      for (const [id,f] of files) {
        if (f) stamps.set(id,(stamps.get(id)||'')+stamp(f)+(f.endsWith('.db')?stamp(f+'-wal'):''));
      }
      const native = new Map();
      const stats={threads:0,turns:rows.length,codex:0,agy:0,claude:0,failed:0};
      for (const row of rows) {
        if (!groups.has(row.tid)) groups.set(row.tid,[]);
        groups.get(row.tid).push(row);
      }
      for (const [tid,turns] of groups) {
        const key = hash(tid);
        const first=turns[0];
        if (reset && !first.imported && first.activeProviderThreadId) {
          const item=reset.get(tid,first.activeProviderThreadId);
          if (item) first.contextResetAt=Date.parse(item.stamp) || 0;
        }
        const signature = hash(JSON.stringify([14,turns,turns.map(t=>[stamps.get(t.session),
          t.session && versions.get(hash(t.session))])]));
        const prev = last.get(key);
        if (prev && prev.signature===signature) {
          index[tid]=prev.summary;
          continue;
        }
        const saved=store.load(key);
        if (!prev && saved?.signature===signature && !turns.some(t=>t.state==='running')) {
          const {$legacyTurns,...records}=JSON.parse(saved.records);
          const json=JSON.stringify(records);
          const summary=summarize(turns,records,json,$legacyTurns);
          if (summary.native || summary.ledger) atomic(path.join(dir,key+'.json'),json);
          index[tid]=summary;
          last.set(key,{signature,summary});
          continue;
        }
        const prior=saved ? JSON.parse(saved.records) : oldRecords(dir,key);
        let steps=0,failed=false,legacyTurns=turns.find(t=>t.imported)?.legacyTurns;
        const details = Object.create(null);
        for (const r of turns) {
          let requests=[];
          try {
            if (r.driver==='codex' && files.get(r.session)) {
              if (!native.has(r.session)) {
                const log=readLog(files.get(r.session),codexReader,readers);
                native.set(r.session,{log,matches:log?.matchSession(r.session,store.match)});
              }
              const {log,matches}=native.get(r.session);
              if (log && r.imported) {
                const ids=log.turnIds();
                const all=[];
                let include=true;
                for (const id of ids) {
                  if (id===r.before) include=false;
                  const group=log.requests(id,r.session,store.match,prior[r.id]?.slice(requests.length),matches);
                  all.push(...group);
                  if (include) requests.push(...group);
                }
                const total=all.reduce((s,x)=>s+x.inputTokens+x.cacheReadTokens+x.outputTokens,0);
                const host=archived.get(r.session);
                const corroborated=host?.driver==='codex' &&
                  host.name===path.basename(files.get(r.session)).replace(/\.zst$/,'') && matchesHostUsage(all,host.rows);
                if (total!==r.expected && !corroborated) {
                  if (!r.boundaryId && ids.length) legacyTurns=ids.length;
                  requests=[];
                }
              } else if (log) requests=log.requests(r.turn,r.session,store.match,prior[r.id],matches);
            } else if (r.driver==='claudeAgent' && files.get(r.session)) {
              if (!native.has(r.session)) native.set(r.session,readLog(files.get(r.session),()=>claudeReader(r.session),readers));
              requests=native.get(r.session)?.requests(r) || [];
            } else if (r.driver==='claudeAgent' && archived.get(r.session)?.driver==='claude') {
              requests=claudeRows(archived.get(r.session).rows,r);
            } else if (r.driver==='antigravity' && files.get(r.session)) {
              if (!native.has(r.session)) native.set(r.session,readAgy(files.get(r.session)));
              requests=native.get(r.session).filter(s=>s.createdAtMs>=Date.parse(r.start) &&
                (!r.finish || s.createdAtMs<=Date.parse(r.finish)));
            }
            if (r.imported && r.providerThreadId && requests.length)
              requests[0]={...requests[0],historyProviderId:r.providerThreadId};
            if (r.imported && r.boundaryId) {
              const cutoff=Date.parse(r.cutoff);
              requests=requests.filter(x=>x.source==='codex'
                ? x.usageCreatedAtMs<cutoff && x.usageEndAtMs<=cutoff : x.createdAtMs<cutoff);
              if (requests.length && r.beforeId) requests[0]={...requests[0],beforeTurn:r.beforeId};
            }
          } catch (error) {
            console.warn('Provider history unavailable',error.code || error.name);
            readers.delete(files.get(r.session));
            stats.failed++;
            failed=true;
          }
          const u = r.usage && JSON.parse(r.usage);
          // Preserve verified T3 history when the provider has pruned the source.
          if (!requests.length && u?.usageStatus==='complete' && r.state==='completed' &&
              Array.isArray(prior[r.id]) && prior[r.id].every(s=>s.source==='agy' && r.driver==='antigravity')) {
            requests=prior[r.id].map(s=>agyRequest(s,{...s,maxContextBudgetTokens:s.limitTokens}));
          }
          if (!requests.length && saved && r.state==='completed' &&
              u?.usageStatus==='complete' &&
              prior[r.id]?.every(s=>s.source===(r.driver==='claudeAgent'?'claude':r.driver))) {
            requests=r.driver==='claudeAgent'?claudeRows(prior[r.id],r):prior[r.id];
          }
          // AGY may prune older breakdowns while retaining the generation metadata.
          if (r.driver==='antigravity') requests.forEach((s,i)=>{
            const old=prior[r.id]?.[i];
            if (!s.contextBreakdown && old?.contextBreakdown && s.createdAtMs===old.createdAtMs &&
                s.modelKey===old.modelKey && s.inputTokens===old.inputTokens &&
                s.cacheReadTokens===old.cacheReadTokens && s.outputTokens===old.outputTokens) {
              s.contextBreakdown=agyRequest(old,old).contextBreakdown;
              if (old.contextMatched) s.contextMatched=true;
            }
          });
          // Native and host accounting are alternatives, never additive.
          if (reconciles(requests,u)) {
            details[r.id]=requests;
            stats[requests[0].source]+=requests.length;
            steps+=requests.length;
          } else if (!r.imported) steps++;
        }
        if (failed) {
          if (prev) index[tid]=prev.summary;
          else index[tid]={stepCount:steps||null,native:false};
          continue;
        }
        if (turns.some(t=>!t.imported)) details.$turns=turnLedger(turns);
        const json=JSON.stringify(details),summary=summarize(turns,details,json,legacyTurns);
        // Keep fallback counts in the private cache and index only. Every
        // property of a published request snapshot must be a request array.
        const cached=summary.legacyTurns ? JSON.stringify({$legacyTurns:summary.legacyTurns}) : json;
        if (saved?.records!==cached || saved.signature!==signature) store.save(key,signature,cached);
        if (prev?.summary.revision!==summary.revision && (summary.native || summary.ledger || prev?.summary.native || prev?.summary.ledger))
          atomic(path.join(dir,key+'.json'),json);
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
