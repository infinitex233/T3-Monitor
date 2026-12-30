// Opt-in, T3 only. Never touch the user's global Codex config or model route.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { endpoint } from '../backend/otel.mjs';

const flags=process.argv.slice(2);
if (!['enable','disable','status'].includes(flags[0])) throw new Error('Choose enable, disable or status');
const file=path.join(process.env.T3_USERDATA_DIR || path.join(os.homedir(),'.t3/userdata'),'settings.json');
const raw=fs.readFileSync(file,'utf8');
const settings=JSON.parse(raw.replace(/^\uFEFF/,''));
const id=flags[1]||'codex';
const instance=settings.providerInstances?.[id];
if (instance?.driver!=='codex') throw new Error('No matching Codex instance');
const old=instance.config.launchArgs??'';
const endpointPattern=/(?:^| )-c otel\.log_user_prompt=false -c otel\.exporter\.otlp-http\.endpoint=http:\/\/127\.0\.0\.1:\d{1,5}\/t3-monitor\/[a-f0-9]{48}\/v1\/logs -c otel\.exporter\.otlp-http\.protocol=json(?= |$)/;
const original=old.replace(endpointPattern,'');
let next=original;
if (flags[0]==='status') {
  console.log(endpointPattern.test(old)?'Configured':'Not configured');
  process.exit(0);
}
if (flags[0]==='enable') {
  if (/\botel[.=]/.test(original) || process.env.T3CODE_CODEX_LAUNCH_ARGS?.trim())
    throw new Error('Resolve existing telemetry or environment overrides first');
  const {route,port}=endpoint();
  const url='http://127.0.0.1:'+port+route;
  next=(original?original+' ':'')+'-c otel.log_user_prompt=false -c otel.exporter.otlp-http.endpoint='+url+
    ' -c otel.exporter.otlp-http.protocol=json';
}
if (old!==next) {
  // T3 can retire the active provider immediately on a launchArgs change.
  // A normal frontend rebuild must never take this path.
  const state=path.join(path.dirname(file),'statev2.sqlite');
  if (fs.existsSync(state)) {
    const db=new DatabaseSync(state,{readOnly:true,allowExtension:false});
    try {
      const active=db.prepare(`SELECT 1 FROM orchestration_v2_projection_runs
        WHERE provider_instance_id=? AND status NOT IN
        ('completed','failed','cancelled','interrupted','rolled_back') LIMIT 1`).get(id);
      if (active) throw new Error('Codex is busy. Change telemetry only when T3 is idle.');
    } finally { db.close(); }
  }
  instance.config.launchArgs=next;
  const tmp=file+'.t3-monitor.tmp';
  const indent=raw.match(/\n([ \t]+)"/)?.[1]||2;
  const json=JSON.stringify(settings,null,indent)+(raw.endsWith('\n')?'\n':'');
  fs.writeFileSync(tmp,json,{flag:'wx'});
  if (fs.readFileSync(file,'utf8')!==raw) {
    fs.unlinkSync(tmp);
    throw new Error('T3 settings changed during update');
  }
  fs.renameSync(tmp,file);
}
console.log(old===next?'Unchanged':'Updated Codex launch arguments for the next App Server');
