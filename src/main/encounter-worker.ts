/** A worker thread holding one shard of the encounters files; see encounter-shard.ts. */
import { EncounterShard, reply, type ShardMessage } from './encounter-shard';
import { parentPort } from 'node:worker_threads';

const shard = new EncounterShard();

parentPort!.on('message', (incoming: ShardMessage) => {
  const { message, transfer } = reply(shard, incoming);
  parentPort!.postMessage(message, transfer);
});
