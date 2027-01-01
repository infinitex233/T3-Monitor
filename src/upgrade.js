import manifest from '../package.json' with {type:'json'};
export {manifest};

let activate;
export function onUpgrade(callback) { activate=callback; }

// Only load a fresh local build. The release API never supplies a module URL.
export async function applyBuild(version) {
  const response=await fetch('/monitor/package.json?build='+Date.now(),{
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Monitor build unavailable');
  const build=await response.json();
  if (!/^monitor-[a-z0-9]+$/.test(build.bundle) || build.version!==version ||
      build.bundle===manifest.bundle || !activate) throw new Error('Monitor build mismatch');
  const next=await import('/'+build.bundle+'/src/host.js');
  if (next.manifest?.version!==version || next.manifest.bundle!==build.bundle)
    throw new Error('Stale monitor module');
  activate(next);
}
