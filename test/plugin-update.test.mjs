import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createUpdater} from '../scripts/update.mjs';
import {installReleaseArchive} from '../scripts/update.mjs';
import {createZip,sha256,readZip} from '../shared/release-archive.mjs';
import {listen} from '../backend/otel.mjs';

const run=promisify(execFile);
test('manual updates bind a confirmed Release tag, preserve edits and retry a failed build',async t=>{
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
  let latest,archive=createZip([{path:'probe.txt',data:Buffer.from('verified')}]);
  const fetch=async url=>String(url).includes('/releases/latest')
    ? new Response(JSON.stringify(latest),{status:200}) : new Response(archive,{status:200});
  function release(version){
    archive=createZip([{path:'probe.txt',data:Buffer.from(version)}]);
    fs.writeFileSync(path.join(upstream,'package.json'),JSON.stringify({name:'t3-monitor',version}));
    remote('add','.');remote('commit','-m',version);
    remote('tag','v'+version);
    latest={tag_name:'v'+version,draft:false,prerelease:false,assets:[{name:'t3-monitor.zip',
      browser_download_url:'https://github.com/infinitex233/T3-Monitor/releases/download/v'+version+'/t3-monitor.zip',
      digest:'sha256:'+sha256(archive),size:archive.length}]};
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
  },{fetch});
  const head=current('rev-parse','HEAD');
  assert.equal((await createUpdater(local,'test')('check')).status,'updateBranch');
  assert.equal((await update('check')).status,'upToDateMsg');
  latest.assets=[];
  assert.equal((await update('check')).status,'upToDateMsg');
  release('0.10.0');
  const checking=update('check');
  assert.equal((await update('check')).status,'updateBusy');
  const first=await checking;
  assert.equal(first.version,'0.10.0');
  release('0.11.0');
  assert.equal((await update('install-'+first.id)).status,'updateRetry');
  const next=await update('check');
  assert.equal(next.version,'0.11.0');
  const install='install-'+next.id;
  remote('commit','--allow-empty','-m','retag');
  remote('tag','-f','v0.11.0');
  assert.equal((await update(install)).status,'updateRetry');
  remote('tag','-f','v0.11.0',next.sha);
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

function bundle(version,extra={}) {
  const files={
    'package.json':JSON.stringify({name:'t3-monitor',version}),
    'scripts/build.mjs':'// build '+version,
    'scripts/watch.mjs':'// watch '+version,
    ...extra,
  };
  const entries=Object.entries(files).map(([path,data])=>({path:'t3-monitor/'+path,data:Buffer.from(data)}));
  const manifest={format:1,version,files:entries.map(({path,data})=>({
    path:path.slice('t3-monitor/'.length),size:data.length,sha256:sha256(data),
  }))};
  return createZip([...entries,{path:'t3-monitor/.t3-release-manifest.json',data:Buffer.from(JSON.stringify(manifest))}]);
}
function unpack(t,archive) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'monitor-zip-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  for (const [name,data] of readZip(archive)) {
    const file=path.join(root,name.slice('t3-monitor/'.length));
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data);
  }
  return root;
}

test('release ZIP updates protect local files and refuse unexpected or unsafe targets',t=>{
  const root=unpack(t,bundle('0.1.1',{'src/old.js':'old'}));
  const file=name=>path.join(root,name);
  fs.mkdirSync(file('dist'));
  fs.writeFileSync(file('dist/local.json'),'private');
  const archive=bundle('0.1.2',{'src/new.js':'added'});
  const transaction=installReleaseArchive(root,archive,'0.1.2');
  assert.equal(fs.existsSync(file('src/old.js')),false);
  assert.equal(fs.readFileSync(file('dist/local.json'),'utf8'),'private');
  transaction.rollback();
  assert.equal(fs.readFileSync(file('src/old.js'),'utf8'),'old');
  assert.equal(fs.existsSync(file('src/new.js')),false);
  for (const target of ['dist/local.json','.git/config','.work/data','src/.env']) {
    assert.throws(()=>installReleaseArchive(root,bundle('0.1.2',{[target]:'overwrite'}),'0.1.2'),/manifest path/);
  }
  const duplicate=bundle('0.1.2',{'src/a.js':'x','src/A.js':'y'});
  assert.throws(()=>readZip(duplicate),/duplicate/);
  assert.throws(()=>installReleaseArchive(root,duplicate,'0.1.2'),error=>error.code==='ARCHIVE');
  for (const target of ['src/new.js','src/old.js']) {
    fs.writeFileSync(file(target),'user edit');
    assert.throws(()=>installReleaseArchive(root,archive,'0.1.2'),error=>error.code==='DIRTY');
    assert.equal(fs.readFileSync(file(target),'utf8'),'user edit');
    fs.unlinkSync(file(target));
  }
  for (const name of ['../escape','NUL.txt','folder/a:b','folder/file.','C:/drive'])
    assert.throws(()=>createZip([{path:'t3-monitor/'+name,data:'no'}]),/Unsafe/);
});

test('release ZIP installations verify asset digest, roll back a failed build and retry',async t=>{
  const root=unpack(t,bundle('0.1.1'));
  fs.mkdirSync(path.join(root,'dist','monitor'),{recursive:true});
  const built=path.join(root,'dist','monitor','package.json');
  fs.writeFileSync(built,JSON.stringify({version:'0.1.1'}));
  const archive=bundle('0.1.2');
  const asset={name:'t3-monitor.zip',
    browser_download_url:'https://github.com/infinitex233/T3-Monitor/releases/download/v0.1.2/t3-monitor.zip',
    digest:'sha256:'+sha256(archive),size:archive.length};
  const release={tag_name:'v0.1.2',draft:false,prerelease:false,assets:[asset]};
  let attempts=0,download=Buffer.alloc(archive.length);
  const fetch=async url=>String(url).includes('/releases/latest') ? Response.json(release) :
    url===asset.browser_download_url ? Response.redirect('https://release-assets.githubusercontent.com/download',302) :
      new Response(download);
  const update=createUpdater(root,'test',async(file,args)=>{
    assert.equal(file,process.execPath);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version,'0.1.2');
    if (++attempts===1) throw new Error('synthetic build failure');
    fs.writeFileSync(built,JSON.stringify({version:'0.1.2'}));
  },{fetch});
  const offer=await update('check');
  assert.equal(offer.status,'available');
  const install='install-'+offer.id;
  assert.equal((await update(install)).status,'updateRetry');
  assert.equal(attempts,0);
  download=archive;
  asset.digest='sha256:'+'0'.repeat(64);
  assert.equal((await update(install)).status,'updateRetry');
  asset.digest='sha256:'+sha256(archive);
  assert.equal((await update(install)).status,'updateBuild');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version,'0.1.1');
  const retry=await update('check');
  assert.equal((await update('install-'+retry.id)).status,'updateReady');
  assert.equal(attempts,2);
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
  assert.equal((await send(app,'install-'+ 'a'.repeat(40))).status,404);
  assert.equal((await send(app,'check','OPTIONS')).status,204);
  assert.equal((await send(app,'check')).status,200);
  assert.equal((await send(app,'install-'+ 'a'.repeat(64))).status,200);
  assert.deepEqual(seen,['check','install-'+ 'a'.repeat(64)]);
});
