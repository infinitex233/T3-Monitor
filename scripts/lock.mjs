import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// An empty, dedicated file gives Windows and Unix an OS-backed lock. No stale
// ownership after a forced exit, no transaction on a telemetry or host DB.
export function acquire(file) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const lock=new DatabaseSync(file,{allowExtension:false});
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    return lock;
  } catch (error) {
    lock.close();
    if (error.errcode===5) return null; // SQLITE_BUSY
    throw error;
  }
}
