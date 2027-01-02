// Companion to the custom frontend. Writes only ignored, local numeric measurements.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { listen } from '../backend/otel.mjs';
import { acquire } from './lock.mjs';
import { dataDir, measurements } from '../backend/measurements.mjs';
import { Worker } from 'node:worker_threads';
import { createMaintenance } from './maintenance.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const marker=path.join(root,'dist','.t3-monitor');
const resources=path.join(process.env.LOCALAPPDATA || '', 'Programs','t3code','resources');
const archive=path.join(resources,'server.asar');
const archiveVersion=path.join(root,'dist','.t3-archive');
const user=process.env.T3_USERDATA_DIR || path.join(os.homedir(),'.t3/userdata');
const pidFile=path.join(dataDir,'collector.pid');
const stamp=file=>fs.statSync(file,{throwIfNoEntry:false})?.mtimeMs;
const once=process.argv.includes('--once');
let lease,store,server,timer,stopping=false,pending=false;
let worker,busy=false,build,previous,last=0,nextRetry=0,archiveTime;
let maintenance;
function publishMaintenance() {
  try { maintenance?.publish(server.address().port); }
  catch (error) { console.error('Maintenance:',error.code || error.name); }
}
function release() {
  if (!lease) return;
  server?.close();
  store?.close();
  try {
    if (Number(fs.readFileSync(pidFile,'utf8'))===process.pid) fs.unlinkSync(pidFile);
  } catch (error) { if (error.code!=='ENOENT') console.error(error.code); }
  lease.close();
  lease=server=store=null;
}
async function stop() {
  if (stopping) return;
  stopping=true;
  clearTimeout(timer);
  // Keep the lease until an in-flight install has committed or rolled back.
  await Promise.all([maintenance?.close(),worker?.terminate()]);
  release();
  process.exit(process.exitCode || 0);
}
process.once('SIGTERM',stop);
process.once('SIGINT',stop);
process.once('exit',release);
const mcp=once?null:createInterface({input:process.stdin,crlfDelay:Infinity});
mcp?.on('line',line=>{
  let request;
  try { request=JSON.parse(line); } catch { return; }
  if (request?.id===undefined) return;
  let result,error;
  if (request.method==='initialize') result={protocolVersion:'2025-03-26',capabilities:{},serverInfo:{name:'t3-monitor-lifecycle',version:'1.0.0'}};
  else if (request.method==='ping') result={};
  else if (request.method==='tools/list') result={tools:[]};
  else error={code:-32601,message:'Method not found'};
  process.stdout.write(JSON.stringify(error?{jsonrpc:'2.0',id:request.id,error}:{jsonrpc:'2.0',id:request.id,result})+'\n');
});
mcp?.once('close',stop);
// The PID is diagnostic only. SQLite releases the lease even after a forced
// shutdown. Standby sessions do no collection, snapshot writes or builds.
function start() {
  if (stopping) return;
  try {
    lease=acquire(path.join(dataDir,'collector.lock'));
    if (!lease) {
      if (once) throw new Error('Collector already running');
      timer=setTimeout(start,1500);
      return;
    }
    if (once) return ready();
    const owner=maintenance=createMaintenance(root,resources);
    server=listen({record(id,row) {store.record(id,row);pending=true;}},undefined,{
      token:owner.token,
      async request(action) {
        if (stopping || owner!==maintenance || !lease) return {status:'updateBusy'};
        const result=await owner.request(action);
        if (result.status==='updateReady') publishMaintenance();
        return result;
      },
    });
    server.once('listening',ready);
    server.once('error',retry);
  } catch (error) { retry(error); }
}
function retry(error) {
  clearTimeout(timer);
  release();
  console.error('Collector:',error.code || error.message);
  if (once) process.exitCode=1;
  else if (!stopping) timer=setTimeout(start,3500);
}
function ready() {
  try {
    store=measurements();
    publishMaintenance();
    fs.writeFileSync(pidFile,String(process.pid));
    archiveTime=fs.existsSync(archiveVersion)?fs.readFileSync(archiveVersion,'utf8'):'';
    tick();
  } catch (error) { retry(error); }
}
function tick() {
  try {
    if (maintenance && !fs.existsSync(path.join(root,'dist','monitor','maintenance.json'))) publishMaintenance();
    if (busy) return;
    const stat=fs.statSync(archive,{throwIfNoEntry:false});
    const mtime=stat && stat.mtimeMs+':'+stat.size;
    if (mtime && mtime!==archiveTime && Date.now()>=nextRetry && !maintenance?.busy) {
      const result=spawnSync(process.execPath,['scripts/build.mjs',resources],{cwd:root,windowsHide:true,stdio:['ignore','ignore','inherit']});
      if ([0,2].includes(result.status)) {
        archiveTime=mtime;
        publishMaintenance();
      }
      else nextRetry=Date.now()+60000;
    }
    if (!fs.existsSync(marker)) return;
    if (!worker || build!==stamp(marker)) {
      build=stamp(marker);
      worker?.terminate();
      const currentWorker=worker=new Worker(new URL('./collect.mjs',import.meta.url));
      worker.on('message',({stats,error})=>{
        if (stopping || currentWorker!==worker) return;
        busy=false;
        if (error) {
          console.error(error);
          pending=true;
          if (once) process.exitCode=1;
        } else if (once || stats.failed) console.error(stats);
        if (once) void stop();
      });
      worker.on('error',err=>console.error(err.code || err.name));
      worker.on('exit',()=>{
        if (stopping || currentWorker!==worker) return;
        busy=false;
        worker=null;
        if (once) { process.exitCode=1; void stop(); }
      });
      previous=null;
    }
    const current=stamp(path.join(user,'statev2.sqlite-wal')) || stamp(path.join(user,'statev2.sqlite'));
    if (pending || !previous || current!==previous || Date.now()-last>=15000) {
      worker.postMessage('collect');
      busy=true;
      pending=false;
      previous=current;
      last=Date.now();
    }
  } catch (err) {
    console.error(err.code || err.name);
    if (once) process.exitCode=1;
  } finally { if (!once && !stopping) timer=setTimeout(tick,3500); }
}
start();
