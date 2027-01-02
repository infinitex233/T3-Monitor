import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const repo=fileURLToPath(new URL('../',import.meta.url));
test('MCP hands off a single collector, including after abrupt shutdown',{timeout:20000},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'t3-monitor-mcp-'));
  const children=[];
  t.after(async()=>{
    for (const {child,ended} of children) {
      if (child.exitCode===null && child.signalCode===null) child.kill();
      await ended;
    }
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:3});
  });
  for (const name of ['scripts','backend','shared','trajectory-metrics.mjs'])
    fs.cpSync(path.join(repo,name),path.join(temp,name),{recursive:true});
  const marker=path.join(temp,'dist','.t3-monitor');
  fs.mkdirSync(path.dirname(marker));
  fs.writeFileSync(marker,'test');
  const user=path.join(temp,'user');fs.mkdirSync(user,{recursive:true});
  fs.writeFileSync(path.join(user,'environment-id'),'local');
  const dbfile=path.join(user,'statev2.sqlite');
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(dbfile);
  db.exec(['CREATE TABLE orchestration_v2_projection_provider_turns(thread_id TEXT,provider_turn_id TEXT,status TEXT,started_at TEXT,completed_at TEXT,payload_json TEXT,provider_thread_id TEXT,run_attempt_id TEXT)',
    'CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,deleted_at TEXT,archived_at TEXT)',
    'CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id TEXT,driver TEXT,payload_json TEXT)',
    'CREATE TABLE orchestration_v2_projection_run_attempts(attempt_id TEXT,run_id TEXT)',
    'CREATE TABLE orchestration_v2_projection_runs(run_id TEXT,status TEXT)'].join(';'));
  db.close();
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address();
  await new Promise(resolve=>socket.close(resolve));
  const data=path.join(user,'t3-monitor');
  const env={...process.env,T3_USERDATA_DIR:user,T3_MONITOR_DATA_DIR:data,T3_MONITOR_PORT:String(port),
    CODEX_HOME:path.join(temp,'codex'),LOCALAPPDATA:path.join(temp,'local')};
  const options={cwd:temp,env,windowsHide:true};
  const pidFile=path.join(data,'collector.pid');
  const credential=path.join(temp,'dist','monitor','maintenance.json');
  const capability=()=>JSON.parse(fs.readFileSync(credential,'utf8'));
  const check=async token=>fetch('http://127.0.0.1:'+port+'/t3-monitor/update',
    {method:'POST',headers:{'X-Monitor-Token':token,'X-Monitor-Action':'check',Connection:'close'}});
  // Exercise the actual supervisor and HTTP transport without contacting GitHub.
  const updater=path.join(temp,'scripts','update.mjs');
  const replaceUpdater=status=>fs.writeFileSync(updater,
    'export const createUpdater=()=>async()=>({status:'+JSON.stringify(status)+'});');
  replaceUpdater('first');
  const owner=()=>{try{return Number(fs.readFileSync(pidFile));}catch{return null;}};
  const refresh=()=>spawnSync(process.execPath,['scripts/watch.mjs','--once'],{...options,encoding:'utf8',timeout:4000});
  let stderr='';
  async function until(predicate) {
    for(let i=0;i<180;i++){if(predicate())return;await wait(30);}
    assert.fail('Timed out waiting for '+predicate+' '+stderr.slice(-240));
  }
  async function launch() {
    const child=spawn(process.execPath,['scripts/watch.mjs'],options);
    const ended=once(child,'close');
    children.push({child,ended});
    let output='';
    child.stdout.setEncoding('utf8').on('data',chunk=>output+=chunk);
    child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
    for (const [id,method] of ['initialize','tools/list'].entries())
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params:{protocolVersion:'2025-03-26'}})+'\n');
    await until(()=>output.trim().split('\n').length===2);
    const [init,list]=output.trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(init.result.serverInfo.name,'t3-monitor-lifecycle');
    assert.deepEqual(list.result.tools,[]);
    return {child,ended};
  }
  const first=await launch();
  await until(()=>owner()===first.child.pid);
  const initial=capability();
  assert.equal(initial.port,port);
  assert.match(initial.token,/^[a-f0-9]{64}$/);
  assert.equal((await (await check(initial.token)).json()).status,'first');
  replaceUpdater('second');
  assert.equal((await (await check(initial.token)).json()).status,'second');
  fs.writeFileSync(updater,`export function createUpdater() {
    let checked=false;
    return async action=>{
      if (action==='check') { checked=true; return {status:'available'}; }
      return {status:checked?'updateReady':'missingOffer'};
    };
  }`);
  assert.equal((await (await check(initial.token)).json()).status,'available');
  replaceUpdater('third');
  const install=await fetch('http://127.0.0.1:'+port+'/t3-monitor/update',{method:'POST',
    headers:{'X-Monitor-Token':initial.token,'X-Monitor-Action':'install-'+'c'.repeat(64),Connection:'close'}});
  assert.equal((await install.json()).status,'updateReady');
  assert.equal((await (await check(initial.token)).json()).status,'third');
  const url='http://127.0.0.1:'+port+'/t3-monitor/'+fs.readFileSync(path.join(data,'receiver'),'utf8')+'/v1/logs';
  const post=()=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json','Connection':'close'},
    body:'{"resourceLogs":[]}',signal:AbortSignal.timeout(1500)});
  assert.equal((await post()).status,200);
  assert.equal(refresh().status,1);
  const second=await launch();
  assert.equal(owner(),first.child.pid);
  assert.doesNotMatch(stderr,/EADDRINUSE|TypeError/);
  first.child.stdin.end();
  await first.ended;
  await until(()=>owner()===second.child.pid);
  assert.notEqual(capability().token,initial.token);
  assert.equal((await check(initial.token)).status,403);
  assert.equal((await check(capability().token)).status,200);
  assert.equal((await post()).status,200);
  const snapshots=path.join(temp,'dist','monitor','local');
  const findIndex=()=>fs.existsSync(snapshots) && fs.readdirSync(snapshots)
    .map(name=>path.join(snapshots,name,'index.json')).find(file=>fs.existsSync(file));
  await until(findIndex);
  const third=await launch();
  second.child.kill('SIGKILL');
  await second.ended;
  await until(()=>owner()===third.child.pid);
  const thirdToken=capability().token;
  assert.equal((await post()).status,200);
  // A successful frontend build replaces the marker. The same MCP owner
  // must start a fresh worker even if the source database hasn't changed.
  const index=findIndex();
  fs.unlinkSync(index);
  fs.unlinkSync(credential);
  const newer=new Date(Date.now()+5000);
  fs.utimesSync(marker,newer,newer);
  await until(()=>findIndex() && fs.existsSync(credential));
  assert.equal(capability().token,thirdToken);
  assert.equal(owner(),third.child.pid);
  assert.equal((await post()).status,200);
  third.child.stdin.end();
  await third.ended;
  assert.equal(fs.existsSync(credential),false);
  assert.equal(owner(),null);
  await assert.rejects(post());
  fs.unlinkSync(index);
  const result=refresh();
  assert.equal(result.status,0,result.stderr);
  assert.equal(fs.existsSync(credential),false);
  assert.equal(fs.readFileSync(index,'utf8'),'{}');
  assert.equal(owner(),null);
});
