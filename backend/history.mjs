import { effortTier } from '../shared/model-identity.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { MEASUREMENT_VERSION } from '../trajectory-metrics.mjs';

// Never infer a provider identity from a title, contents or nearby timestamp.
// v1 cursor data survives migration even when no provider turn was materialized.
export function importedThreads(database, turns) {
  const present=new Set(turns.map(r=>r.session).filter(Boolean));
  const current=new Map();
  for (const row of turns) if (!current.has(row.tid)) current.set(row.tid,row);
  const source=database.prepare("SELECT 1 FROM sqlite_master WHERE name='provider_session_runtime'").get();
  if (!source) return [];
  const rows=database.prepare(`SELECT t.thread_id tid, t.default_provider driver,
    active.provider_thread_id activeId, active.driver activeDriver,
    json_extract(active.payload_json,'$.nativeThreadRef.nativeId') activeSession,
    first.provider_turn_id boundaryId,first.started_at cutoff,
    json_extract(first.payload_json,'$.nativeTurnRef.nativeId') boundaryTurn,
    coalesce(json_extract(first.payload_json,'$.nativeThreadRef.nativeId'),
      json_extract(pt.payload_json,'$.nativeThreadRef.nativeId')) boundarySession,
    CASE WHEN json_valid(r.resume_cursor_json) THEN json_extract(r.resume_cursor_json,'$.turnCount') END legacyTurns,
    CASE WHEN json_valid(r.resume_cursor_json) THEN
      CASE t.default_provider WHEN 'codex' THEN json_extract(r.resume_cursor_json,'$.threadId')
        WHEN 'claudeAgent' THEN json_extract(r.resume_cursor_json,'$.resume') END END session
    FROM orchestration_v2_projection_threads t
    LEFT JOIN provider_session_runtime r ON r.thread_id=t.thread_id
    LEFT JOIN orchestration_v2_projection_provider_threads active
      ON active.provider_thread_id=json_extract(t.payload_json,'$.activeProviderThreadId')
    LEFT JOIN orchestration_v2_projection_provider_turns first ON first.provider_turn_id=(
      SELECT v.provider_turn_id FROM orchestration_v2_projection_provider_turns v
      WHERE v.thread_id=t.thread_id
      ORDER BY v.started_at,v.provider_turn_id LIMIT 1)
    LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id=first.provider_thread_id
    WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND
      (first.provider_turn_id IS NULL OR json_extract(t.payload_json,'$.historyOrigin')='v1_import')`).all();
  const used=new Set(),ambiguous=new Set();
  for (const {session} of rows) {
    if (used.has(session)) ambiguous.add(session);
    used.add(session);
  }
  const result=[];
  for (const r of rows) {
    // A rolled-back first turn still separates v1 from v2. Only the UI
    // anchor follows the first remaining visible turn.
    const first=current.get(r.tid);
    if (r.boundaryId && ((first && first.session!==r.session) || r.boundarySession!==r.session ||
        !Number.isFinite(Date.parse(r.cutoff)) ||
        turns.some(t=>t.session===r.session && t.tid!==r.tid))) continue;
    const valid=typeof r.session==='string' && r.session.length>0 &&
      (first || !present.has(r.session)) && !ambiguous.has(r.session);
    if (!valid && (first || r.boundaryId)) continue;
    const providerThreadId=valid && !r.boundaryId && r.activeDriver===r.driver &&
      r.activeSession===r.session ? r.activeId : undefined;
    result.push({...r,session:valid?r.session:null,id:'$history',imported:true,state:'completed',providerThreadId,
      before:r.boundaryTurn,beforeId:first?.id});
  }
  return result;
}

export function codexPath(file,session,root) {
  if (!file || typeof session!=='string') return;
  if (file.startsWith(path.sep.repeat(2)+'?'+path.sep)) file=file.slice(4);
  const base=path.basename(file);
  if (!base.startsWith('rollout-') || !base.includes(session) ||
      !['sessions','archived_sessions'].some(n=>path.resolve(file).startsWith(path.resolve(root,n)+path.sep))) return;
  const pair=file.endsWith('.zst') ? file.slice(0,-4) : file+'.zst';
  return [file,pair].find(f=>fs.statSync(f,{throwIfNoEntry:false})?.isFile());
}

// Only direct project transcripts. Skip subagent trees and ambiguous copies.
export function claudeFiles(root=path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(),'.claude'),'projects')) {
  const files=new Map();
  if (!fs.existsSync(root)) return files;
  for (const project of fs.readdirSync(root,{withFileTypes:true})) {
    if (!project.isDirectory()) continue;
    const dir=path.join(root,project.name);
    for (const file of fs.readdirSync(dir,{withFileTypes:true})) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
      const id=file.name.slice(0,-6);
      files.set(id,files.has(id)?null:path.join(dir,file.name));
    }
  }
  return files;
}

export function claudeReader(session) {
  const entries=new Map();
  function read(line) {
    if (!line.trim()) return;
    const event=JSON.parse(line);
    if (event.type!=='assistant' || event.sessionId!==session || event.isSidechain) return;
    const {id,model,usage:u}=event.message || {};
    const at=Date.parse(event.timestamp);
    if (!id || !u || !Number.isFinite(at) || model==='<synthetic>') return;
    const cache=u.cache_read_input_tokens??0,write=u.cache_creation_input_tokens??0;
    if (![u.input_tokens,cache,write,u.output_tokens].every(n=>Number.isSafeInteger(n)&&n>=0)) return;
    // Blocks of a single assistant message repeat usage. Keep its final counters.
    entries.set(id,{source:'claude',modelKey:model,createdAtMs:at,inputTokens:u.input_tokens+write,
      effort:effortTier(event.message.output_config?.effort ?? event.message.effort ?? event.effort) || undefined,
      cacheReadTokens:cache,cacheCreationTokens:write,outputTokens:u.output_tokens,
      isComplete:true,measurementVersion:MEASUREMENT_VERSION,ttftSource:'unavailable',
      speedSampleEligible:false,speedReason:'missing_ttft'});
  }
  return {read,requests:r=>claudeRows(entries.values(),r)};
}

// A shared millisecond belongs to the next turn. A gap belongs to neither.
export function claudeRows(rows,r) {
  if (r.imported) return [...rows];
  const start=Date.parse(r.start), end=r.finish?Date.parse(r.finish):Infinity;
  const next=r.historyUntil?Date.parse(r.historyUntil):Infinity;
  return [...rows].filter(s=>s.createdAtMs>=start && s.createdAtMs<=end && s.createdAtMs<next);
}

// T3 retains numeric Claude accounting after the transcript is rotated.
// Require both file identity and per-record session identity. Never follow
// paths from the cache, nor decode cross-file spans or unknown tuple shapes.
export function cachedClaudeRows(entry, cache, session) {
  if (entry?.p!=='claude' || entry.mr!==0 || !Array.isArray(entry.r) || !Array.isArray(entry.t)) return;
  const records=new Map();
  for (const tuple of [...entry.r,...entry.t]) {
    if (!Array.isArray(tuple) || tuple.length<11 || tuple.length>15) return;
    const [createdAtMs,model,owner,input,cacheReadTokens,cacheCreationTokens,outputTokens,thinkingTokens,key]=tuple;
    const modelKey=cache.models[model];
    if (![createdAtMs,model,owner,input,cacheReadTokens,cacheCreationTokens,outputTokens,thinkingTokens]
        .every(n=>Number.isSafeInteger(n) && n>=0) || thinkingTokens>outputTokens ||
        cache.sessions[owner]!==session || typeof key!=='string' || !key || (tuple[14]??1)!==1 ||
        typeof modelKey!=='string' || !modelKey || modelKey.length>256) return;
    const row={source:'claude',modelKey,createdAtMs,inputTokens:input+cacheCreationTokens,
      cacheReadTokens,cacheCreationTokens,outputTokens,thinkingTokens,isComplete:true,
      measurementVersion:MEASUREMENT_VERSION,ttftSource:'unavailable',
      speedSampleEligible:false,speedReason:'missing_ttft'};
    if (records.has(key) && JSON.stringify(records.get(key))!==JSON.stringify(row)) return;
    records.set(key,row);
  }
  return [...records.values()];
}

// Some migrated Codex ledgers include a fork's parent balance or omit billed
// responses. Require the host to independently report the full sequence with
// matching timestamps and all counters before accepting a divergent ledger.
export function matchesHostUsage(rows,host) {
  return !!rows.length && rows.length===host?.length && rows.every((r,i)=>{
    const a=host[i];
    return Math.abs((r.usageEndAtMs??(r.usageCreatedAtMs??r.createdAtMs)+Math.round(r.totalDurationSec*1000))-a[0])<=100 &&
      r.inputTokens===a[1]+a[3] && r.cacheReadTokens===a[2] && (r.cacheCreationTokens??0)===a[3] &&
      r.outputTokens===a[4] && r.thinkingTokens===a[5];
  });
}

function codexCounters(entry,cache,session) {
  if (entry?.p!=='codex' || entry.mr!==0 || !Array.isArray(entry.r) || !Array.isArray(entry.t)) return;
  const rows=[];
  for (const a of [...entry.r,...entry.t]) {
    if (!Array.isArray(a) || a.length<11 || a.length>15 || (a[14]??1)!==1 ||
        cache.sessions[a[2]]!==session || !a.slice(0,8).every(n=>Number.isSafeInteger(n) && n>=0)) return;
    rows.push([a[0],...a.slice(3,8)]);
  }
  return rows;
}

export function usageArchive(root) {
  let signature,archive=new Map();
  return sessions=>{
    if (!sessions.size) return new Map();
    const name=fs.readdirSync(root).filter(n=>/^usage-scan-cache-v\d+\.json$/.test(n))
      .sort((a,b)=>a.localeCompare(b,'en',{numeric:true})).at(-1);
    if (!name) return new Map();
    const base=path.join(root,name),delta=base+'.changes';
    const revision=JSON.stringify([name,...[base,delta].map(f=>fs.statSync(f,{throwIfNoEntry:false})?.mtimeMs),
      ...[...sessions].sort()]);
    if (signature===revision) return archive;
    const data=JSON.parse(fs.readFileSync(base,'utf8'));
    const changes=fs.existsSync(delta)?JSON.parse(fs.readFileSync(delta,'utf8')):null;
    const entries=new Map(),duplicates=new Set();
    const apply=(cache,include)=>{
      if (!Array.isArray(cache.models) || !Array.isArray(cache.sessions)) return;
      for (const [i,[file,entry]] of Object.entries(cache.files).entries()) {
        if (include && !include.has(i)) continue;
        const name=path.basename(file).replace(/\.zst$/,'');
        const session=entry?.p==='codex' ? cache.sessions[entry.r?.[0]?.[2]??entry.t?.[0]?.[2]] :
          path.basename(name,'.jsonl');
        if (!name.endsWith('.jsonl') || !sessions.has(session) || !name.includes(session)) continue;
        if (entries.has(session) && entries.get(session).file!==file) duplicates.add(session);
        const rows=entry.p==='codex'?codexCounters(entry,cache,session):cachedClaudeRows(entry,cache,session);
        entries.set(session,{file,name,rows,driver:entry.p});
      }
    };
    const aligned=changes?.baseId && changes.baseId===data.baseId;
    const include=aligned && Array.isArray(changes.order)?new Set():null;
    if (include) {
      const limit=Object.keys(data.files).length;
      for (const [start,n] of changes.order) {
        if (!Number.isSafeInteger(start) || start<0 || !Number.isSafeInteger(n) || n<=0) return new Map();
        for(let i=start;i<Math.min(start+n,limit);i++) include.add(i);
      }
    }
    apply(data,include);
    if (aligned) apply(changes);
    archive=new Map();
    for (const [session,{name,rows,driver}] of entries)
      if (rows?.length && !duplicates.has(session)) archive.set(session,{name,driver,rows});
    signature=revision;
    return archive;
  };
}
