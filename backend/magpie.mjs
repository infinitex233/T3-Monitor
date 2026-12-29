// Optional, read-only gateway measurements. Never persist session/response IDs,
// account metadata, URL, folder, tool names or prompt contents in monitor assets.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';

function dataDirectory() {
  if (process.env.MAGPIE_DATA_DIR) return process.env.MAGPIE_DATA_DIR;
  const dirs = [path.join(os.homedir(),'.config','magpie')];
  if (process.platform === 'win32') {
    try {
      const exe = execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
        '(Get-Process -Name magpie -ErrorAction SilentlyContinue | Select-Object -First 1).Path'],
        {encoding:'utf8',windowsHide:true,timeout:4000,stdio:['ignore','pipe','ignore']}).trim();
      if (path.isAbsolute(exe)) dirs.unshift(path.join(path.dirname(exe),'data'));
    } catch {}
  }
  return dirs.find(dir=>fs.existsSync(path.join(dir,'usage.jsonl'))) || dirs[0];
}

const valid = n => Number.isSafeInteger(n) && n >= 0;
const kinds = new Map(Object.entries({
  system:'systemPromptTokens',tools:'systemToolsTokens',skills:'skillsTokens',
  memory:'memoryTokens',files:'filesTokens',results:'toolResultsTokens',
  chat:'chatTokens',upstream:'upstreamTokens',
}));
export function promptParts(prompt) {
  if (!prompt?.counted || !Array.isArray(prompt.parts) || !valid(prompt.tokens)) return;
  const counts={};
  let sum=0;
  for (const part of prompt.parts) {
    if (!valid(part?.tokens)) return;
    const key=kinds.get(part.kind) || 'unclassifiedTokens';
    const mcp = part.kind === 'tools' && Array.isArray(part.items)
      ? part.items.reduce((s,i)=>s+(i?.tag==='mcp' && valid(i.tokens) ? i.tokens : 0),0) : 0;
    if (mcp > part.tokens) return;
    if (mcp) counts.mcpToolsTokens=(counts.mcpToolsTokens || 0)+mcp;
    counts[key]=(counts[key] || 0)+part.tokens-mcp;
    sum+=part.tokens;
  }
  return sum===prompt.tokens ? counts : undefined;
}

export function magpieIndex(dir=dataDirectory()) {
  const files=new Map(), usage=new Map(), routes=new Map();
  const changed=new Set();
  function add(row, routing) {
    const session=row.native_session || row.session;
    const id=routing ? row.responseId : row.response_id;
    if (!session || !id || row.agent!=='codex' || row.status!==200) return;
    if (routing) {
      const parts=promptParts(row.prompt);
      if (!parts) return;
      routes.set(id,{id:row.id,parts,input:row.prompt.tokens});
    } else {
      const {t,ms,ttft_ms:ttft,first_reasoning_ms:think,flow_ms:flow}=row;
      const start=Date.parse(t);
      if (!Number.isFinite(start) || !valid(ms) || !valid(ttft) || !ttft || ttft>ms) return;
      usage.set(id,{session,route:row.route_id,start,ms,ttft,think,flow,
        input:row.in,cache:row.cache_read,output:row.out});
    }
    changed.add(usage.get(id)?.session || session);
  }
  function scan(file,routing) {
    const stat=fs.statSync(file,{throwIfNoEntry:false});
    if (!stat?.isFile()) return;
    const gz=file.endsWith('.gz');
    let state=files.get(file);
    if (state?.mtime===stat.mtimeMs && state.size===stat.size && state.ino===stat.ino) return;
    if (!state || gz || state.ino!==stat.ino || stat.size<=state.size) state={size:0,tail:Buffer.alloc(0)};
    const consume = data => {
      const buf=Buffer.concat([state.tail,data]);
      let start=0,end;
      while ((end=buf.indexOf(10,start))>=0) {
        try { add(JSON.parse(buf.toString('utf8',start,end)),routing); } catch {}
        start=end+1;
      }
      state.tail=Buffer.from(buf.subarray(start));
    };
    if (gz) {
      consume(gunzipSync(fs.readFileSync(file),{maxOutputLength:128*1024*1024}));
    } else {
      const fd=fs.openSync(file,'r');
      try {
        const buf=Buffer.alloc(1024*1024);
        while (state.size<stat.size) {
          const n=fs.readSync(fd,buf,0,Math.min(buf.length,stat.size-state.size),state.size);
          if (!n) return;
          consume(buf.subarray(0,n));
          state.size+=n;
        }
      } finally {fs.closeSync(fd);}
    }
    files.set(file,{...state,ino:stat.ino,mtime:stat.mtimeMs,size:stat.size});
  }
  function refresh() {
    changed.clear();
    try { scan(path.join(dir,'usage.jsonl'),false); } catch {}
    const folder=path.join(dir,'routing');
    try {
      for (const name of fs.readdirSync(folder)) if (/^\d{4}-\d{2}-\d{2}\.jsonl(\.gz)?$/.test(name)) {
        try { scan(path.join(folder,name),true); } catch {}
      }
    } catch {}
    return changed;
  }
  function match(session,id,row) {
    const r=usage.get(id);
    if (!r || r.session!==session || r.input!==row.inputTokens || r.cache!==row.cacheReadTokens ||
        r.output!==row.outputTokens) return;
    const route=routes.get(id);
    const parts=route && route.id===r.route && route.input===r.input+r.cache ? route.parts : undefined;
    return {start:r.start,ms:r.ms,ttft:r.ttft,think:r.think,flow:r.flow,parts};
  }
  return {refresh,match};
}
