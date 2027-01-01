import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { integrate } from './host.mjs';
import { acquire } from './lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const resources = process.argv[2] || path.join(process.env.LOCALAPPDATA || '', 'Programs', 't3code', 'resources');
const out = path.join(root, '.work', 'staged');
const destDir = path.join(root,'dist');
const lock=acquire(path.join(root,'.work','build.lock'));
if (!lock) throw new Error('Another T3 Monitor build is already running');
process.once('exit',()=>lock.close());

// Read only the embedded web client's packed regular files. Never write to the installation.
const archiveFile=path.join(resources,'server.asar');
const source=fs.statSync(archiveFile);
const archive = fs.readFileSync(archiveFile);
const base = 8 + archive.readUInt32LE(4);
const header = JSON.parse(archive.toString('utf8', 16, 16 + archive.readUInt32LE(12)));
function bytes(entry) {
  const offset = Number(entry.offset);
  if (entry.unpacked || entry.link || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(entry.size) || entry.size < 0 || base + offset + entry.size > archive.length)
    throw new Error('Unexpected ASAR file entry');
  return archive.subarray(base + offset, base + offset + entry.size);
}
const { version } = JSON.parse(bytes(header.files['package.json']));
const client = header.files.apps.files.server.files.dist.files.client;
const candidates = Object.keys(client.files.assets?.files??{}).filter(f=>/^ChatView-[^/]+[.]js$/.test(f));
const chatAsset = 'assets/'+candidates[0];
let patched;
try {
  if (candidates.length!==1) throw new Error('No unique ChatView');
  patched=integrate(bytes(client.files.assets.files[candidates[0]]).toString('utf8'));
} catch (e) {
  console.warn(e.message+'; keeping native frontend');
  process.exitCode=2;
}
function unpack(dir, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const [name, file] of Object.entries(dir.files)) {
    if (!name || path.win32.basename(name) !== name || name === '.' || name === '..' || /[\/:]/.test(name)) throw new Error('Invalid asset path');
    const dest = path.join(target, name);
    if (file.files) unpack(file, dest);
    else if (file.unpacked) {
      const filePath = path.join(resources, 'server.asar.unpacked', 'apps/server/dist/client', path.relative(out, dest));
      if (fs.statSync(filePath).size !== file.size) throw new Error('Asset mismatch: ' + name);
      fs.copyFileSync(filePath, dest);
    } else if (dest !== path.join(out, 'index.html')) fs.writeFileSync(dest, bytes(file));
  }
}
if (fs.existsSync(out) && (fs.lstatSync(out).isSymbolicLink() || !fs.existsSync(path.join(out,'.t3-monitor'))))
  throw new Error('Refusing to replace an unmanaged dist directory');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out, '.t3-monitor'), version);
unpack(client, out);
const bundle = 'monitor-'+Date.now().toString(36);
// Preserve Vite's original preload asset. Give both the dynamic ChatView import
// and its dependency graph fresh URLs across desktop custom-frontend reloads.
let html = bytes(client.files['index.html']).toString('utf8');
if (patched && (!html.includes('<head>') || !/^assets\/ChatView-[\w-]+\.js$/.test(chatAsset))) {
  console.warn('Unsupported frontend entry point; keeping native frontend');
  patched = null;
  process.exitCode = 2;
}
if (patched) {
  const entry = 'assets/' + bundle + '-chat.js';
  const map = JSON.stringify({ imports: { ['/' + chatAsset]: '/' + entry } });
  html = html.replace('<head>', '<head><script type="importmap">' + map +
    '</script><script type="module" src="/' + bundle + '/src/escape.js"></script>');
  fs.writeFileSync(path.join(out, entry), patched.replace('../monitor/src/bridge.js','../'+bundle+'/src/bridge.js'));
}
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'));
fs.copyFileSync(path.join(root, 'third-party', 'T3-Code-MIT.txt'), path.join(out, 'LICENSE-T3'));
if (!patched && process.argv.includes('--require-monitor')) process.exit(2);
const target = path.join(out, 'monitor');
const {version:pluginVersion}=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
for (const folder of ['src', 'shared']) {
  fs.cpSync(path.join(root, folder), path.join(target, folder), { recursive: true });
}
for (const file of ['trajectory-metrics.mjs','backend/model-pricing.mjs','backend/pricing-catalog.mjs']) {
  fs.mkdirSync(path.dirname(path.join(target,file)),{recursive:true});
  fs.copyFileSync(path.join(root,file),path.join(target,file));
}
const styles = ['tokens','base','animations','controls','views-overview','views-consumption',
  'views-tables','views-settings','overlay','modern-ui','liquid-glass'];
const css = styles.map(name => fs.readFileSync(path.join(root, 'src', 'styles', name + '.css'), 'utf8')).join('\n');
fs.writeFileSync(path.join(target, 'styles.js'), 'export default ' + JSON.stringify(css));
const monitorPort=Number(process.env.T3_MONITOR_PORT || 43187);
if (!Number.isInteger(monitorPort) || monitorPort<1 || monitorPort>65535) throw new Error('Invalid monitor port');
fs.writeFileSync(path.join(target,'package.json'),JSON.stringify({version:pluginVersion,type:'module',monitorPort,bundle}));
fs.cpSync(target,path.join(out,bundle),{recursive:true});
// Preserve only the locally generated snapshots during a frontend exchange.
// Never include the database or the telemetry receiver in the web bundle.
const local=path.join(destDir,'monitor','local');
if (fs.existsSync(path.join(destDir,'.t3-monitor')) && fs.existsSync(local) &&
    !fs.lstatSync(local).isSymbolicLink()) {
  for (const env of fs.readdirSync(local,{withFileTypes:true})) {
    if (!env.isDirectory() || !/^[a-f0-9]{64}$/.test(env.name)) continue;
    const dir=path.join(target,'local',env.name);
    fs.mkdirSync(dir,{recursive:true});
    for (const file of fs.readdirSync(path.join(local,env.name),{withFileTypes:true}))
      if (file.isFile() && /^(index|[a-f0-9]{64})\.json$/.test(file.name))
        fs.copyFileSync(path.join(local,env.name,file.name),path.join(dir,file.name));
  }
}
const current=fs.statSync(archiveFile);
if (source.mtimeMs!==current.mtimeMs || source.size!==current.size) throw new Error('T3 updated during build');
fs.writeFileSync(path.join(out,'.t3-archive'),source.mtimeMs+':'+source.size);
fs.writeFileSync(path.join(out, 'index.html'), html);
if (fs.existsSync(destDir) && (fs.lstatSync(destDir).isSymbolicLink() ||
    !fs.existsSync(path.join(destDir,'.t3-monitor')))) throw new Error('Unmanaged dist');
const old=path.join(root,'.work','previous');
if (fs.existsSync(old)) {
  if (!fs.existsSync(path.join(old,'.t3-monitor')) || fs.lstatSync(old).isSymbolicLink()) throw new Error('Unmanaged staging area');
  fs.rmSync(old,{recursive:true});
}
if (fs.existsSync(destDir)) fs.renameSync(destDir,old);
try {
  fs.renameSync(out,destDir);
} catch(error) {
  if (fs.existsSync(old)) fs.renameSync(old,destDir);
  throw error;
}
// The new frontend is already live. A delayed Windows file unlock must not
// cause the installer to roll back only the source tree.
try { if (fs.existsSync(old)) fs.rmSync(old,{recursive:true,maxRetries:3}); }
catch { console.warn('Previous frontend cleanup deferred until the next build'); }
console.log('T3 Code',version,patched?'composer monitor':'native fallback',destDir);
