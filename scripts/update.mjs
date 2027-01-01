// The renderer cannot supply a URL, path, branch or command.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const exec=promisify(execFile);
const official=/^https:\/\/github\.com\/infinitex233\/T3-Monitor(?:\.git)?\/?$/i;
const version=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function newer(a,b) {
  const parts=b.split('.').map(BigInt);
  for (const [i,n] of a.split('.').map(BigInt).entries()) if (n!==parts[i]) return n>parts[i];
  return false;
}

export function createUpdater(root,resources,run=exec) {
  const options={cwd:root,windowsHide:true,timeout:30000,
    env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}};
  const git=async(...args)=>(await run('git',args,options)).stdout.trim();
  const read=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8')).version;
  const branchOK=async()=>await git('branch','--show-current')==='main' &&
    official.test(await git('remote','get-url','origin'));
  let busy=false,offer;
  return async action=>{
    if (busy) return {status:'updateBusy'};
    busy=true;
    try {
      const install=action!=='check';
      if (install && (!offer || action!=='install-'+offer)) return {status:'updateRetry'};
      if (!fs.existsSync(path.join(root,'.git')) || !await branchOK()) return {status:'updateBranch'};
      const installed=read('package.json'), built=read('dist/monitor/package.json');
      if (!version.test(installed) || !version.test(built)) return {status:'updateRetry'};
      const head=await git('rev-parse','HEAD');
      // A dedicated ref avoids consuming a concurrent fetch's FETCH_HEAD.
      const ref='refs/t3-monitor/updates/main';
      await git('fetch','--no-write-fetch-head','--no-tags','--no-recurse-submodules','origin','+refs/heads/main:'+ref);
      const sha=await git('rev-parse','--verify',ref+'^{commit}');
      if (!/^[a-f0-9]{40}$/.test(sha)) return {status:'updateRetry'};
      const pkg=JSON.parse(await git('show',sha+':package.json'));
      if (pkg.name!=='t3-monitor' || typeof pkg.version!=='string' || !version.test(pkg.version))
        return {status:'updateRetry'};
      const rebuild=head===sha && installed===pkg.version && newer(installed,built);
      if (!rebuild && !newer(pkg.version,installed)) return {status:'upToDateMsg'};
      if (!install || sha!==offer) {
        offer=sha;
        return {status:'available',version:pkg.version,sha,rebuild};
      }
      if (!await branchOK() || await git('rev-parse','HEAD')!==head) return {status:'updateBranch'};
      if (await git('status','--porcelain','--untracked-files=all')) return {status:'updateDirty'};
      if (!rebuild) {
        try { await git('merge-base','--is-ancestor',head,sha); }
        catch { return {status:'updateBranch'}; }
        await git('merge','--ff-only','--no-overwrite-ignore',sha);
      }
      try {
        await run(process.execPath,['scripts/build.mjs',resources,'--require-monitor'],{...options,timeout:0});
        if (read('dist/monitor/package.json')!==pkg.version) return {status:'updateBuild'};
      } catch { return {status:'updateBuild'}; }
      offer=undefined;
      return {status:'updateReady',version:pkg.version};
    } catch { return {status:'updateRetry'}; }
    finally { busy=false; }
  };
}
