// Manual, release-pinned updates for Git and clean release-archive installs.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readZip, sha256, releasePath } from '../shared/release-archive.mjs';

const exec=promisify(execFile);
const repository='infinitex233/T3-Monitor';
const releaseApi='https://api.github.com/repos/'+repository+'/releases/latest';
const official=/^https:\/\/github\.com\/infinitex233\/T3-Monitor(?:\.git)?\/?$/i;
const version=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const maxArchive=64*1024*1024;
function newer(a,b) {
  const left=a.split('.').map(BigInt),right=b.split('.').map(BigInt);
  for (let i=0;i<3;i++) if (left[i]!==right[i]) return left[i]>right[i];
  return false;
}
const fail=(code,message)=>Object.assign(new Error(message),{code});
const isRecord=value=>value && typeof value==='object' && !Array.isArray(value);
async function latestRelease(fetcher,installed) {
  const response=await fetcher(releaseApi,{headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},
    redirect:'error',signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw fail('REMOTE','Release check failed');
  const data=await response.json();
  if (!isRecord(data) || data.draft || data.prerelease || typeof data.tag_name!=='string' || !data.tag_name.startsWith('v') || !version.test(data.tag_name.slice(1)))
    throw fail('REMOTE','Invalid stable release');
  const versionName=data.tag_name.slice(1);
  // Older releases predate the ZIP channel. No asset is needed to report that
  // this installation is already current.
  if (!newer(versionName,installed)) return {version:versionName,tag:data.tag_name};
  const assets=Array.isArray(data.assets)?data.assets:[];
  const asset=assets.find(item=>item?.name==='t3-monitor.zip');
  const expected='https://github.com/'+repository+'/releases/download/'+data.tag_name+'/t3-monitor.zip';
  if (!asset || asset.browser_download_url!==expected || !/^sha256:[a-f0-9]{64}$/.test(asset.digest || '') ||
      !Number.isSafeInteger(asset.size) || asset.size<22 || asset.size>maxArchive)
    throw fail('REMOTE','Release archive metadata unavailable');
  return {version:versionName,tag:data.tag_name,url:expected,id:asset.digest.slice(7),size:asset.size};
}

async function releaseArchive(fetcher,release) {
  const options={redirect:'manual',signal:AbortSignal.timeout(45000)};
  let response=await fetcher(release.url,options);
  if (response.status===302) {
    const url=new URL(response.headers.get('location'));
    if (url.origin!=='https://release-assets.githubusercontent.com') throw fail('REMOTE','Invalid download origin');
    response=await fetcher(url.href,options);
  }
  if (!response.ok || !response.body) throw fail('REMOTE','Release download failed');
  const chunks=[];
  let size=0;
  for await (const chunk of response.body) {
    if ((size+=chunk.length)>release.size) throw fail('ARCHIVE','Unexpected release size');
    chunks.push(chunk);
  }
  const data=Buffer.concat(chunks);
  if (data.length!==release.size || data.length>maxArchive || sha256(data)!==release.id)
    throw fail('ARCHIVE','Release archive checksum mismatch');
  return data;
}

function validateBundle(archive,expectedVersion) {
  let entries;
  try { entries=readZip(archive,{maxBytes:maxArchive,maxFiles:10000}); }
  catch { throw fail('ARCHIVE','Invalid release archive'); }
  const prefix='t3-monitor/';
  const raw=entries.get(prefix+'.t3-release-manifest.json');
  let manifest;
  try { manifest=JSON.parse(raw); } catch { throw fail('ARCHIVE','Release manifest missing'); }
  if (manifest?.format!==1 || manifest.version!==expectedVersion || !Array.isArray(manifest.files) || manifest.files.length>10000)
    throw fail('ARCHIVE','Release manifest does not match release');
  const listed=new Set();
  for (const row of manifest.files) {
    if (!isRecord(row) || !releasePath(row.path) || row.path==='.t3-release-manifest.json' || listed.has(row.path))
      throw fail('ARCHIVE','Invalid release manifest path');
    listed.add(row.path);
    const file=entries.get(prefix+row.path);
    if (!file || file.length!==row.size || sha256(file)!==row.sha256) throw fail('ARCHIVE','Release file checksum mismatch');
  }
  if (!listed.has('scripts/build.mjs') || !listed.has('scripts/watch.mjs') || entries.size!==listed.size+1 || [...entries.keys()].some(name=>!name.startsWith(prefix)))
    throw fail('ARCHIVE','Unexpected release archive files');
  const pkg=entries.get(prefix+'package.json');
  let metadata;
  try { metadata=JSON.parse(pkg); } catch { throw fail('ARCHIVE','Release package metadata missing'); }
  if (metadata?.name!=='t3-monitor' || metadata.version!==expectedVersion) throw fail('ARCHIVE','Release version mismatch');
  return {entries,manifest};
}

function targetFor(root,relative) {
  if (!releasePath(relative)) throw fail('ARCHIVE','Unsafe release target');
  const target=path.resolve(root,...relative.split('/'));
  const base=path.resolve(root)+path.sep;
  if (!target.startsWith(base)) throw fail('ARCHIVE','Release target escaped installation');
  let current=path.resolve(root);
  for (const part of relative.split('/').slice(0,-1)) {
    current=path.join(current,part);
    const stat=fs.lstatSync(current,{throwIfNoEntry:false});
    if (stat?.isSymbolicLink()) throw fail('DIRTY','Symbolic links prevent safe update');
  }
  return target;
}

function readManagedInstall(root) {
  if (fs.lstatSync(root).isSymbolicLink()) throw fail('DIRTY','Installation root is a symbolic link');
  const marker=path.join(root,'.t3-release-manifest.json');
  if (!fs.lstatSync(marker,{throwIfNoEntry:false})?.isFile()) throw fail('PACKAGE','Missing release manifest');
  let previous,previousMarker;
  try {
    previousMarker=fs.readFileSync(marker);
    previous=JSON.parse(previousMarker);
  } catch { throw fail('PACKAGE','Install from the release ZIP first, or use the Git checkout updater'); }
  if (previous?.format!==1 || !Array.isArray(previous.files) || previous.files.length>10000 || !version.test(previous.version)) throw fail('PACKAGE','Installed release manifest is invalid');
  const oldFiles=new Map(),names=new Set();
  for (const row of previous.files) {
    if (!isRecord(row) || !releasePath(row.path) || names.has(row.path.toLowerCase())) throw fail('PACKAGE','Installed manifest is invalid');
    const target=targetFor(root,row.path);
    const stat=fs.lstatSync(target,{throwIfNoEntry:false});
    if (!stat?.isFile() || stat.isSymbolicLink()) throw fail('DIRTY','Installed files changed');
    if (stat.size!==row.size) throw fail('DIRTY','Installed files changed');
    const data=fs.readFileSync(target);
    if (data.length!==row.size || sha256(data)!==row.sha256) throw fail('DIRTY','Local edits prevent updating');
    names.add(row.path.toLowerCase());
    oldFiles.set(row.path,data);
  }
  if (!oldFiles.has('package.json') || JSON.parse(oldFiles.get('package.json')).version!==previous.version)
    throw fail('PACKAGE','Installed release version mismatch');
  return {marker,previousMarker,oldFiles};
}

// Replace the directory entry on restore as well. Never follow a link that
// appeared at the destination after the initial check.
function replaceFile(target,data) {
  const temp=target+'.t3-update-'+randomUUID();
  fs.writeFileSync(temp,data,{flag:'wx'});
  try { fs.renameSync(temp,target); }
  finally { fs.rmSync(temp,{force:true}); }
}

export function installReleaseArchive(root,archive,expectedVersion) {
  const {entries,manifest}=validateBundle(archive,expectedVersion);
  const {marker,previousMarker,oldFiles}=readManagedInstall(root);
  const nextFiles=new Map(manifest.files.map(row=>[row.path,entries.get('t3-monitor/'+row.path)]));
  for (const name of nextFiles.keys()) {
    if (!oldFiles.has(name) && fs.lstatSync(targetFor(root,name),{throwIfNoEntry:false}))
      throw fail('DIRTY','Unmanaged file blocks update');
  }
  const nextFilesMarker=entries.get('t3-monitor/.t3-release-manifest.json');
  const written=new Set();
  let settled=false;
  const restore=()=>{
    if (settled) return;
    settled=true;
    for (const name of written) {
      const target=targetFor(root,name);
      if (!oldFiles.has(name)) fs.rmSync(target,{force:true});
    }
    for (const [name,data] of oldFiles) {
      const target=targetFor(root,name);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      replaceFile(target,data);
    }
    replaceFile(marker,previousMarker);
  };
  try {
    for (const [name,data] of nextFiles) {
      const target=targetFor(root,name);
      const stat=fs.lstatSync(target,{throwIfNoEntry:false});
      if (stat && (!stat.isFile() || stat.isSymbolicLink()) ) throw fail('DIRTY','Unexpected release target');
      if (stat && !oldFiles.has(name)) throw fail('DIRTY','Unmanaged file blocks update');
      fs.mkdirSync(path.dirname(target),{recursive:true});
      replaceFile(target,data);
      written.add(name);
    }
    for (const name of oldFiles.keys()) if (!nextFiles.has(name)) fs.rmSync(targetFor(root,name),{force:true});
    replaceFile(marker,nextFilesMarker);
  } catch (error) {
    try { restore(); } catch { throw fail('ROLLBACK','Update failed and rollback needs attention'); }
    throw error;
  }
  return {
    rollback(){
      if (settled) return;
      // A build can take long enough for the user to start editing files.
      // Never replace those edits with our in-memory backup.
      for (const [name,data] of nextFiles) {
        const file=targetFor(root,name);
        if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile() || !fs.readFileSync(file).equals(data))
          throw fail('DIRTY','Files changed during build');
      }
      for (const name of oldFiles.keys()) {
        if (!nextFiles.has(name) && fs.lstatSync(targetFor(root,name),{throwIfNoEntry:false}))
          throw fail('DIRTY','File recreated during build');
      }
      if (!fs.lstatSync(marker,{throwIfNoEntry:false})?.isFile() || !fs.readFileSync(marker).equals(nextFilesMarker))
        throw fail('DIRTY','Manifest changed during build');
      restore();
    },
    commit(){settled=true;},
  };
}

export function createUpdater(root,resources,run=exec,deps={}) {
  const options={cwd:root,windowsHide:true,timeout:30000,
    env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}};
  const git=async(...args)=>(await run('git',args,options)).stdout.trim();
  const fetcher=deps.fetch || globalThis.fetch;
  const read=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8')).version;
  const branchOK=async()=>await git('branch','--show-current')==='main' && official.test(await git('remote','get-url','origin'));
  let busy=false,offer;
  return async action=>{
    if (busy) return {status:'updateBusy'};
    busy=true;
    try {
      const install=action!=='check';
      if (install && (!offer || action!=='install-'+offer.id)) return {status:'updateRetry'};
      const hasGit=fs.existsSync(path.join(root,'.git'));
      if (!install) offer=undefined;
      if (hasGit && !await branchOK()) return {status:'updateBranch'};
      const installed=read('package.json'),built=read('dist/monitor/package.json');
      if (!version.test(installed) || !version.test(built)) return {status:'updateRetry'};
      const needsBuild=newer(installed,built);
      if (needsBuild && !hasGit && !install) readManagedInstall(root);
      const latest=await latestRelease(fetcher,needsBuild ? built : installed);
      if (!newer(latest.version,installed) && !(needsBuild && installed===latest.version))
        return {status:'upToDateMsg',version:built};
      let head,ref,sha,pkg;
      if (hasGit) {
        head=await git('rev-parse','HEAD');
        ref='refs/t3-monitor/releases/'+latest.tag;
        await git('fetch','--no-write-fetch-head','--no-tags','--no-recurse-submodules','origin','+refs/tags/'+latest.tag+':'+ref);
        sha=await git('rev-parse','--verify',ref+'^{commit}');
        if (!/^[a-f0-9]{40}$/.test(sha)) return {status:'updateRetry'};
        pkg=JSON.parse(await git('show',sha+':package.json'));
        if (pkg.name!=='t3-monitor' || pkg.version!==latest.version) return {status:'updateRetry'};
      } else {
        pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
        if (pkg.name!=='t3-monitor') return {status:'updateRetry'};
      }
      const rebuild=needsBuild && installed===latest.version && (!hasGit || head===sha);
      if (!rebuild && !newer(latest.version,installed)) return {status:'updateBranch'};
      if (!install) {
        offer={...latest,sha,head,hasGit,installed};
        return {status:'available',version:latest.version,id:latest.id,sha,rebuild};
      }
      if (latest.id!==offer.id || latest.tag!==offer.tag || hasGit!==offer.hasGit ||
          sha!==offer.sha || head!==offer.head || installed!==offer.installed) return {status:'updateRetry'};
      if (hasGit) {
        if (!await branchOK() || await git('rev-parse','HEAD')!==head) return {status:'updateBranch'};
        if (await git('status','--porcelain','--untracked-files=all')) return {status:'updateDirty'};
        if (!rebuild) {
          try { await git('merge-base','--is-ancestor',head,sha); }
          catch { return {status:'updateBranch'}; }
          await git('merge','--ff-only','--no-overwrite-ignore',sha);
        }
      }
      let archive;
      if (!hasGit) {
        try { archive=await releaseArchive(fetcher,latest); }
        catch { return {status:'updateDownload'}; }
      }
      let transaction;
      try {
        if (archive && rebuild) {
          // A failed build can leave newer sources in place when rollback
          // protected a user's edit. Recheck each file and the published
          // manifest immediately before rebuilding, without rewriting sources.
          const {entries}=validateBundle(archive,latest.version);
          const {previousMarker}=readManagedInstall(root);
          if (!previousMarker.equals(entries.get('t3-monitor/.t3-release-manifest.json')))
            throw fail('DIRTY','Installed manifest differs from release');
        } else if (archive) transaction=installReleaseArchive(root,archive,latest.version);
        await run(process.execPath,['scripts/build.mjs',resources,'--require-monitor'],{...options,timeout:0});
        if (read('dist/monitor/package.json')!==latest.version) throw fail('BUILD','Version mismatch after build');
        transaction?.commit();
      } catch (error) {
        // Roll back sources only when we can confirm the original frontend
        // is still installed. A missing or unreadable build is inconclusive.
        if (transaction || hasGit || rebuild) {
          try {
            if (read('dist/monitor/package.json')!==built) return {status:'updateUnconfirmed'};
          } catch { return {status:'updateUnconfirmed'}; }
        }
        try {
          if (hasGit && !rebuild) {
            if (!await branchOK() || await git('rev-parse','HEAD')!==sha ||
                await git('status','--porcelain','--untracked-files=all'))
              return {status:'updateChanged'};
            await git('reset','--keep',head);
          }
          transaction?.rollback();
        } catch (rollback) {
          return {status:rollback.code==='DIRTY'?'updateChanged':'updateRollback'};
        }
        return {status:error?.code==='DIRTY'?'updateDirty':error?.code==='PACKAGE'?'updatePackage':
          error?.code==='ROLLBACK'?'updateRollback':error?.code==='ARCHIVE'?'updateDownload':'updateBuild'};
      }
      offer=undefined;
      return {status:'updateReady',version:latest.version};
    } catch (error) {
      return {status:error?.code==='DIRTY'?'updateDirty':error?.code==='PACKAGE'?'updatePackage':'updateRetry'};
    } finally { busy=false; }
  };
}
