import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createZip, sha256, releasePath } from '../shared/release-archive.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=path.join(root,'.work','release','t3-monitor.zip');
// Read the index blobs directly so checkout line endings, local files and
// unstaged edits cannot affect the published checksums.
const rows=execFileSync('git',['ls-files','--stage','-z'],{cwd:root}).toString('utf8')
  .split('\0').filter(Boolean).map(line=>{
    const [meta,name]=line.split('\t');
    const [mode,id,stage]=meta.split(' ');
    return {mode,id,stage,name};
  }).filter(row=>releasePath(row.name));
const files=rows.map(row=>row.name);
for (const name of ['scripts/watch.mjs','scripts/update.mjs','scripts/maintenance.mjs','scripts/update-worker.mjs',
    'scripts/build.mjs','src/bridge.js','src/host.js',
    'src/upgrade.js','shared/release-archive.mjs','third-party/T3-Code-MIT.txt','LICENSE','package.json']) {
  if (!files.includes(name)) throw new Error('Missing release file: '+name);
}
const blobs=execFileSync('git',['cat-file','--batch'],{cwd:root,maxBuffer:64*1024*1024,
  input:rows.map(row=>row.id+'\n').join('')});
let offset=0;
const entries=rows.map(({mode,id,stage,name})=>{
  const end=blobs.indexOf(10,offset);
  const [oid,kind,length]=blobs.toString('ascii',offset,end).split(' ');
  if (!/^100(644|755)$/.test(mode) || stage!=='0' || oid!==id || kind!=='blob')
    throw new Error('Invalid release file: '+name);
  const data=blobs.subarray(end+1,end+1+Number(length));
  offset=end+2+data.length;
  return {path:'t3-monitor/'+name,data};
});
const manifest={format:1,version:JSON.parse(entries[files.indexOf('package.json')].data).version,
  files:entries.map(entry=>({path:entry.path.slice('t3-monitor/'.length),size:entry.data.length,sha256:sha256(entry.data)}))};
entries.push({path:'t3-monitor/.t3-release-manifest.json',data:Buffer.from(JSON.stringify(manifest))});
fs.mkdirSync(path.dirname(output),{recursive:true});
fs.writeFileSync(output,createZip(entries));
console.log('Packed '+files.length+' source files to '+output);
