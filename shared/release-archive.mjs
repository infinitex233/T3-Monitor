import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';

export const safeName=name=>typeof name==='string' && name.length>0 && name.length<=512 &&
  !name.startsWith('/') && !/^[a-z]:/i.test(name) && !name.includes('\\') && !name.includes('\0') &&
  name.split('/').every(part=>part && part!=='.' && part!=='..' && !/[:<>|?*\x00-\x1f]/.test(part) &&
    !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part));

export function createZip(files) {
  const local=[],central=[];
  let offset=0;
  const clock=0,date=33; // Reproducible ZIP timestamp (1980-01-01).
  for (const entry of files) {
    if (!safeName(entry.path)) throw new Error('Unsafe release path');
    const name=Buffer.from(entry.path,'utf8'),data=Buffer.from(entry.data),compressed=deflateRawSync(data),sum=crc32(data);
    const head=Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50,0);head.writeUInt16LE(20,4);head.writeUInt16LE(0x0800,6);
    head.writeUInt16LE(8,8);head.writeUInt16LE(clock,10);head.writeUInt16LE(date,12);
    head.writeUInt32LE(sum,14);head.writeUInt32LE(compressed.length,18);head.writeUInt32LE(data.length,22);
    head.writeUInt16LE(name.length,26);head.writeUInt16LE(0,28);
    local.push(head,name,compressed);
    const row=Buffer.alloc(46);
    row.writeUInt32LE(0x02014b50,0);row.writeUInt16LE(0x031e,4);row.writeUInt16LE(20,6);
    row.writeUInt16LE(0x0800,8);row.writeUInt16LE(8,10);row.writeUInt16LE(clock,12);row.writeUInt16LE(date,14);
    row.writeUInt32LE(sum,16);row.writeUInt32LE(compressed.length,20);row.writeUInt32LE(data.length,24);
    row.writeUInt16LE(name.length,28);row.writeUInt16LE(0,30);row.writeUInt16LE(0,32);
    row.writeUInt16LE(0,34);row.writeUInt16LE(0,36);row.writeUInt32LE(0x81a40000,38);row.writeUInt32LE(offset,42);
    central.push(row,name);
    offset+=head.length+name.length+compressed.length;
  }
  const directory=Buffer.concat(central),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,directory,end]);
}

export function readZip(buffer,{maxBytes=64*1024*1024,maxFiles=10000}={}) {
  if (!Buffer.isBuffer(buffer) || buffer.length<22 || buffer.length>maxBytes) throw new Error('Invalid release archive size');
  let end=-1;
  for (let i=buffer.length-22;i>=Math.max(0,buffer.length-65557);i--) if (buffer.readUInt32LE(i)===0x06054b50) {end=i;break;}
  if (end<0) throw new Error('Missing ZIP directory');
  const count=buffer.readUInt16LE(end+10),size=buffer.readUInt32LE(end+12),start=buffer.readUInt32LE(end+16);
  if (count>maxFiles || start+size!==end || end+22!==buffer.length || buffer.readUInt32LE(end+4)!==0 || buffer.readUInt16LE(end+8)!==count) throw new Error('Invalid ZIP directory');
  const files=new Map(), names=new Set();
  let cursor=start,total=0;
  for (let i=0;i<count;i++) {
    if (cursor+46>start+size || buffer.readUInt32LE(cursor)!==0x02014b50) throw new Error('Invalid ZIP entry');
    const flags=buffer.readUInt16LE(cursor+8),method=buffer.readUInt16LE(cursor+10);
    const expectedCrc=buffer.readUInt32LE(cursor+16),compressedSize=buffer.readUInt32LE(cursor+20),uncompressedSize=buffer.readUInt32LE(cursor+24);
    const nameLength=buffer.readUInt16LE(cursor+28),extraLength=buffer.readUInt16LE(cursor+30),commentLength=buffer.readUInt16LE(cursor+32);
    const external=buffer.readUInt32LE(cursor+38),localOffset=buffer.readUInt32LE(cursor+42);
    if (flags!==0x0800 || method!==8 || uncompressedSize>maxBytes || total+uncompressedSize>maxBytes)
      throw new Error('Unsupported ZIP entry');
    const name=buffer.toString('utf8',cursor+46,cursor+46+nameLength);
    if (!safeName(name) || names.has(name.toLowerCase()) || ((external>>>16)&0xf000)===0xa000)
      throw new Error('Unsafe or duplicate ZIP path');
    if (localOffset+30>start || buffer.readUInt32LE(localOffset)!==0x04034b50) throw new Error('Invalid ZIP header');
    const localName=buffer.readUInt16LE(localOffset+26),localExtra=buffer.readUInt16LE(localOffset+28);
    const localFlags=buffer.readUInt16LE(localOffset+6),localMethod=buffer.readUInt16LE(localOffset+8);
    if (localFlags!==flags || localMethod!==method || buffer.readUInt32LE(localOffset+14)!==expectedCrc ||
        buffer.readUInt32LE(localOffset+18)!==compressedSize || buffer.readUInt32LE(localOffset+22)!==uncompressedSize ||
        buffer.toString('utf8',localOffset+30,localOffset+30+localName)!==name)
      throw new Error('ZIP headers do not match');
    const dataStart=localOffset+30+localName+localExtra;
    if (dataStart+compressedSize>start) throw new Error('Invalid ZIP payload');
    const raw=buffer.subarray(dataStart,dataStart+compressedSize);
    const data=inflateRawSync(raw,{maxOutputLength:Math.max(1,uncompressedSize)});
    if (data.length!==uncompressedSize || crc32(data)!==expectedCrc) throw new Error('Corrupt ZIP entry');
    names.add(name.toLowerCase()); files.set(name,data);total+=data.length;
    cursor+=46+nameLength+extraLength+commentLength;
  }
  if (cursor!==start+size) throw new Error('Unexpected ZIP directory data');
  return files;
}

export function sha256(data) { return createHash('sha256').update(data).digest('hex'); }

// The release installer never manages generated assets, user data or Git metadata.
export function releasePath(name) {
  return safeName(name) && !name.split('/').some(part=>part.startsWith('.')) &&
    /^(?:(?:backend|shared|scripts)\/[\w-]+\.mjs|src\/[\w/-]+\.(?:js|css|png|svg)|assets\/[\w-]+\.svg|third-party\/T3-Code-MIT\.txt|trajectory-metrics\.mjs|LICENSE|CHANGELOG\.md|README(?:\.zh-CN)?\.md|package\.json)$/.test(name);
}
