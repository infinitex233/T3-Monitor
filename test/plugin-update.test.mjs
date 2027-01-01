import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createUpdater} from '../scripts/update.mjs';
import {listen} from '../backend/otel.mjs';

const run=promisify(execFile);
test('manual updates bind a confirmed revision, preserve edits and retry a failed build',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'monitor-plugin-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const upstream=path.join(root,'upstream'),local=path.join(root,'local');
  fs.mkdirSync(upstream);
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
  const remote=(...args)=>git(upstream,...args);
  const current=(...args)=>git(local,...args);
  remote('init','-b','main');
  remote('config','user.email','monitor@example.invalid');
  remote('config','user.name','Monitor');
  fs.writeFileSync(path.join(upstream,'.gitignore'),'dist/');
  function release(version){
    fs.writeFileSync(path.join(upstream,'package.json'),JSON.stringify({name:'t3-monitor',version}));
    remote('add','.');remote('commit','-m',version);
  }
  release('0.9.0');git(root,'clone',upstream,local);
  const dist=path.join(local,'dist/monitor');fs.mkdirSync(dist,{recursive:true});
  const build=()=>fs.copyFileSync(path.join(local,'package.json'),path.join(dist,'package.json'));
  build();let fail=true;
  const update=createUpdater(local,'test',async(file,args,opts)=>{
    if(file==='git'){
      if(args[0]==='remote')return {stdout:'https://github.com/infinitex233/T3-Monitor.git'};
      return run(file,args,opts);
    }
    assert.deepEqual(args,['scripts/build.mjs','test','--require-monitor']);
    if(fail)throw new Error();
    build();
  });
  const head=current('rev-parse','HEAD');
  assert.equal((await createUpdater(local,'test')('check')).status,'updateBranch');
  assert.equal((await update('check')).status,'upToDateMsg');
  release('0.10.0');
  const checking=update('check');
  assert.equal((await update('check')).status,'updateBusy');
  const first=await checking;
  assert.equal(first.version,'0.10.0');
  release('0.11.0');
  const next=await update('install-'+first.sha);
  assert.equal(next.version,'0.11.0');
  const install='install-'+next.sha;
  fs.writeFileSync(path.join(local,'mine'),'unchanged');
  assert.equal((await update(install)).status,'updateDirty');
  assert.equal(current('rev-parse','HEAD'),head);
  fs.unlinkSync(path.join(local,'mine'));
  assert.equal((await update(install)).status,'updateBuild');
  assert.equal(current('rev-parse','HEAD'),next.sha);
  assert.equal((await update('check')).rebuild,true);
  fail=false;
  assert.equal((await update(install)).status,'updateReady');
  assert.equal((await update('check')).status,'upToDateMsg');
});

test('maintenance accepts only fixed desktop actions separately from OTLP',async t=>{
  const seen=[];
  const server=listen({},{port:0,route:'/telemetry'},action=>{seen.push(action);return {status:'ok'};});
  await once(server,'listening');t.after(()=>server.close());
  const send=(origin,action,method='POST')=>fetch('http://127.0.0.1:'+server.address().port+'/t3-monitor/update',
    {method,headers:{origin,'x-monitor-action':action,connection:'close'}});
  const app='t3code://app';
  assert.equal((await send('https://example.invalid','check')).status,404);
  assert.equal((await send(app,'install-other')).status,404);
  assert.equal((await send(app,'check','OPTIONS')).status,204);
  assert.equal((await send(app,'check')).status,200);
  assert.deepEqual(seen,['check']);
});
