// Companion to the custom frontend. Writes only ignored, local numeric measurements.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { listen } from '../backend/otel.mjs';
import { measurements } from '../backend/measurements.mjs';
import { collector } from '../backend/local.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const marker=path.join(root,'dist','.t3-monitor');
const lock=path.join(root,'.work','collector.pid');
const resources=path.join(process.env.LOCALAPPDATA || '', 'Programs','t3code','resources');
const archive=path.join(resources,'server.asar');
const archiveVersion=path.join(root,'dist','.t3-archive');
const user=process.env.T3_USERDATA_DIR || path.join(os.homedir(),'.t3/userdata');
const stamp=file=>fs.statSync(file,{throwIfNoEntry:false})?.mtimeMs;
const once=process.argv.includes('--once');
if (!once) {
  fs.mkdirSync(path.dirname(lock),{recursive:true});
  if (fs.existsSync(lock)) {
    const pid=Number(fs.readFileSync(lock));
    let alive=false;
    if (pid>0) try {process.kill(pid,0);alive=true;} catch {}
    if (alive) throw new Error('Collector already running');
    fs.unlinkSync(lock);
  }
  fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
  process.on('exit',()=>{if (fs.existsSync(lock) && Number(fs.readFileSync(lock))===process.pid) fs.unlinkSync(lock);});
}
const store=measurements();
let pending=false;
const server=once?null:listen({record(id,row) {store.record(id,row);pending=true;}});
server?.on('error',error=>console.error('Telemetry receiver:',error.code));
process.on('exit',()=>store.close());
const archiveStamp=()=>{
  const s=fs.statSync(archive,{throwIfNoEntry:false});
  return s && s.mtimeMs+':'+s.size;
};
let archiveTime=fs.existsSync(archiveVersion)?fs.readFileSync(archiveVersion,'utf8'):'';
let update,build,previous,last=0,nextRetry=0;
function tick() {
  if (!once && (!fs.existsSync(lock) || Number(fs.readFileSync(lock))!==process.pid)) {server?.close();return;}
  try {
    const mtime=archiveStamp();
    if (mtime && mtime!==archiveTime && Date.now()>=nextRetry) {
      const result=spawnSync(process.execPath,['scripts/build.mjs',resources],{cwd:root,windowsHide:true,stdio:'inherit'});
      if ([0,2].includes(result.status)) archiveTime=mtime;
      else nextRetry=Date.now()+60000;
    }
    if (!fs.existsSync(marker)) return;
    if (!update || build!==stamp(marker)) {
      build=stamp(marker);
      update=collector(undefined,store);
      previous=null;
    }
    const current=stamp(path.join(user,'statev2.sqlite-wal')) || stamp(path.join(user,'statev2.sqlite'));
    if (pending || !previous || current!==previous || Date.now()-last>=15000) {
      const stats=update();
      pending=false;
      if (!previous) console.log(stats);
      previous=current;
      last=Date.now();
    }
  } catch (err) {
    console.error(err.code || err.name);
    if (once) process.exitCode=1;
  } finally { if (!once) setTimeout(tick,3500); }
}
tick();
