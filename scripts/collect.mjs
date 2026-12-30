// Keep CPU-heavy historical decompression off the MCP and OTLP event loop.
// A single worker belongs to the lease owner. Recreating it after a build also
// reloads the collector modules without restarting the user's T3 session.
import { parentPort } from 'node:worker_threads';
import { collector } from '../backend/local.mjs';
import { measurements } from '../backend/measurements.mjs';

const store=measurements();
const update=collector(undefined,store);
parentPort.on('message',()=>{
  try { parentPort.postMessage({stats:update()}); }
  catch (error) { parentPort.postMessage({error:error.code || error.name}); }
});
