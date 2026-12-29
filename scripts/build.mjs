import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatAsset, hostVersion, integrate } from './host.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const resources = process.argv[2] || path.join(process.env.LOCALAPPDATA || '', 'Programs', 't3code', 'resources');
const out = path.join(root, 'dist');

// Read only the embedded web client's packed regular files. Never write to the installation.
const archive = fs.readFileSync(path.join(resources, 'server.asar'));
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
if (version !== hostVersion) throw new Error('T3 version ' + version + ' unsupported. Expected ' + hostVersion);
const client = header.files.apps.files.server.files.dist.files.client;
const chat = chatAsset.split('/').reduce((dir, key) => dir.files[key], client);
const patched = integrate(bytes(chat).toString('utf8'));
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
fs.mkdirSync(out);
fs.writeFileSync(path.join(out, '.t3-monitor'), version);
unpack(client, out);
fs.writeFileSync(path.join(out, chatAsset), patched);
for (const name of ['LICENSE','LICENSE-T3']) fs.copyFileSync(path.join(root, name), path.join(out, name));
const target = path.join(out, 'monitor');
for (const folder of ['src', 'shared']) {
  fs.cpSync(path.join(root, folder), path.join(target, folder), { recursive: true });
}
const styles = ['tokens','base','animations','controls','views-overview','views-consumption',
  'views-tables','views-settings','overlay','modern-ui','liquid-glass'];
const css = styles.map(name => fs.readFileSync(path.join(root, 'src', 'styles', name + '.css'), 'utf8')).join('\n');
fs.writeFileSync(path.join(target, 'styles.js'), 'export default ' + JSON.stringify(css));
fs.writeFileSync(path.join(out, 'index.html'), bytes(client.files['index.html']));
console.log('T3 Code ' + version + ' · View → Use Custom Frontend…\n' + out);
