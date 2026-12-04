/**
 * Vitest's stand-in for `./encounter-worker?nodeWorker`, which only electron-vite can build: a
 * shard on the test's own thread that answers like a worker, copying every message both ways as
 * postMessage does.
 */
import { EncounterShard, reply, type ShardMessage } from './encounter-shard';
import { EventEmitter } from 'node:events';
import { type Worker } from 'node:worker_threads';

export default function createEncounterWorker(): Worker {
  const shard = new EncounterShard();
  const worker = new EventEmitter();

  return Object.assign(worker, {
    postMessage(incoming: ShardMessage) {
      const copy = structuredClone(incoming);
      setImmediate(() => worker.emit('message', structuredClone(reply(shard, copy).message)));
    },
    terminate: async () => 0,
    unref: () => {},
  }) as unknown as Worker;
}
