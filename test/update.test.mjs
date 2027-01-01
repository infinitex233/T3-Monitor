import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquire } from '../scripts/lock.mjs';

const repo=fileURLToPath(new URL('../',import.meta.url));

// Feed the actual builder an isolated, minimal archive with no known mount
// point. The live desktop directory is never used by this test.
test('unknown frontend falls back to native and a damaged update preserves it',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'monitor-update-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for (const name of ['scripts','shared','src','backend','trajectory-metrics.mjs','LICENSE','third-party','package.json'])
    fs.cpSync(path.join(repo,name),path.join(root,name),{recursive:true});
  const parts=[];
  let offset=0;
  function file(content) {
    const bytes=Buffer.from(content);
    parts.push(bytes);
    const entry={size:bytes.length,offset:String(offset)};
    offset+=entry.size;
    return entry;
  }
  const dir=files=>({files});
  const html='<html><head></head><body>Native client</body></html>';
  const client=dir({'index.html':file(html),assets:dir({'NewComposer.js':file('export default 1')})});
  const tree=dir({'package.json':file('{"version":"future"}'),
    apps:dir({server:dir({dist:dir({client})})})});
  const header=Buffer.from(JSON.stringify(tree));
  const prefix=Buffer.alloc(16);
  prefix.writeUInt32LE(header.length+8,4);
  prefix.writeUInt32LE(header.length,12);
  const archive=path.join(root,'server.asar');
  fs.writeFileSync(archive,Buffer.concat([prefix,header,...parts]));
  const run=()=>spawnSync(process.execPath,['scripts/build.mjs',root],{cwd:root,encoding:'utf8'});
  const native=path.join(root,'dist','index.html');
  const active=acquire(path.join(root,'.work','build.lock'));
  try {
    assert.match(run().stderr,/Another T3 Monitor build/);
    assert.equal(fs.existsSync(path.join(root,'.work','staged')),false);
  } finally { active.close(); }
  assert.equal(run().status,2);
  assert.equal(fs.readFileSync(native,'utf8'),html);
  const strict=spawnSync(process.execPath,['scripts/build.mjs',root,'--require-monitor'],{cwd:root});
  assert.equal(strict.status,2);
  assert.equal(fs.readFileSync(native,'utf8'),html);
  assert.deepEqual(fs.readFileSync(path.join(root,'dist','LICENSE')),fs.readFileSync(path.join(repo,'LICENSE')));
  assert.deepEqual(fs.readFileSync(path.join(root,'dist','LICENSE-T3')),
    fs.readFileSync(path.join(repo,'third-party','T3-Code-MIT.txt')));
  const local=path.join(root,'dist','monitor','local','a'.repeat(64));
  fs.mkdirSync(local,{recursive:true});
  fs.writeFileSync(path.join(local,'index.json'),'{}');
  fs.writeFileSync(path.join(local,'private.sqlite'),'never copy');
  assert.equal(run().status,2);
  assert.equal(fs.readFileSync(path.join(local,'index.json'),'utf8'),'{}');
  assert.ok(!fs.existsSync(path.join(local,'private.sqlite')));
  fs.writeFileSync(archive,'short');
  assert.equal(run().status,1);
  assert.equal(fs.readFileSync(native,'utf8'),html);
});
