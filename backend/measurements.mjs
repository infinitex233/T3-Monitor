import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const dataDir=process.env.T3_MONITOR_DATA_DIR ||
  path.join(process.env.T3_USERDATA_DIR || path.join(os.homedir(),'.t3/userdata'),'t3-monitor');
export const hash = value => createHash('sha256').update(value).digest('hex');
const valid=n=>Number.isSafeInteger(n) && n>=0;
const tolerance=2000;

// The provider database is never written. Keep only numeric measurements,
// opaque session / turn keys and the normalized display records outside dist.
export function measurements(file=path.join(dataDir,'monitor.sqlite')) {
  if (file!==':memory:') fs.mkdirSync(path.dirname(file),{recursive:true});
  const db=new DatabaseSync(file,{allowExtension:false});
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS timings (
      id INTEGER PRIMARY KEY, session TEXT, start INTEGER, end INTEGER, ttft INTEGER,
      think INTEGER, flow INTEGER, input INTEGER, cache INTEGER, output INTEGER,
      UNIQUE(session,end,input,cache,output));
    CREATE TABLE IF NOT EXISTS snapshots (
      thread TEXT PRIMARY KEY, signature TEXT, records TEXT);`);
  const insert=db.prepare('INSERT OR IGNORE INTO timings(session,start,end,ttft,think,flow,input,cache,output) VALUES(?,?,?,?,?,?,?,?,?)');
  const find=db.prepare('SELECT * FROM timings WHERE session=? AND end BETWEEN ? AND ? AND input=? AND cache=? AND output=? LIMIT 2');
  const changes=db.prepare('SELECT id,session FROM timings WHERE id>? ORDER BY id');
  const snapshot=db.prepare('SELECT signature,records FROM snapshots WHERE thread=?');
  const save=db.prepare('INSERT OR REPLACE INTO snapshots VALUES(?,?,?)');
  const drop=db.prepare('DELETE FROM snapshots WHERE thread=?');
  let last=db.prepare('SELECT max(id) AS n FROM timings').get().n || 0;
  return {
    record(id,r) {
      if(!id || ![r.start,r.end,r.input,r.output,r.cache].every(valid) || r.cache>r.input ||
         r.start>=r.end || !(r.ttft>0 || r.think>0) ||
         ![r.ttft,r.think,r.flow].every(v=>v==null || valid(v) && v<=r.end-r.start)) return;
      insert.run(hash(id),r.start,r.end,r.ttft??null,r.think??null,r.flow??null,r.input,r.cache,r.output);
    },
    match(session,row) {
      if (!session) return;
      const found=find.all(hash(session),row.end-tolerance,row.end+tolerance,
        row.inputTokens+row.cacheReadTokens,row.cacheReadTokens,row.outputTokens);
      if (found.length!==1 || found[0].start<(row.earliest??row.createdAtMs)-tolerance) return;
      const {start,end,ttft,think,flow}=found[0];
      return {start,ms:end-start,ttft,think,flow,source:'otel'};
    },
    changes() {
      const rows=changes.all(last);
      if(rows.length) last=rows.at(-1).id;
      return new Set(rows.map(r=>r.session));
    },
    load:key=>snapshot.get(key),
    save:(key,sig,json)=>save.run(key,sig,json),
    prune(keep) {
      for (const {thread} of db.prepare('SELECT thread FROM snapshots').all())
        if (!keep.has(thread)) drop.run(thread);
    },
    close:()=>db.close(),
  };
}

// An existing T3 Monitor snapshot may hold the only observation for an old
// request. Recheck turn, position, counters and finish time. Never import text.
export function previousTiming(old,row) {
  if (old?.source!=='codex' || !['magpie','history','otel'].includes(old.ttftSource) ||
      !['modelKey','inputTokens','cacheReadTokens','outputTokens','thinkingTokens'].every(k=>old[k]===row[k])) return;
  const start=old.createdAtMs, ms=Math.round(old.totalDurationSec*1000);
  const ttft=Math.round(old.nativeTtftSec*1000),think=Math.round(old.decodeStartSec*1000);
  if(!valid(start)||!valid(ms)||!valid(ttft)||!ttft||ttft>ms||
    Math.abs(start+ms-row.end)>tolerance || start<(row.earliest??row.createdAtMs)-tolerance) return;
  return {start,ms,ttft,think:valid(think)&&think<ttft?think:null,
    held:old.speedReason==='held_burst', source:'history'};
}
