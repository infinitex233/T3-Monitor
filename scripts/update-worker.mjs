// One module graph per update attempt. Keep the checked offer in this worker
// until the matching install, then drop it along with its ESM cache.
import { parentPort, workerData } from 'node:worker_threads';
import { createUpdater } from './update.mjs';

const update=createUpdater(workerData.root,workerData.resources);
parentPort.on('message',async action=>parentPort.postMessage(await update(action)));
