/**
 * The worker threads that hold the encounters files, each a shard of them (encounter-shard.ts),
 * so parsing and transforming run on several cores and off the thread that answers the UI.
 */
/* eslint-disable max-classes-per-file -- the pool's own wrapper for each worker */
import createEncounterWorker from './encounter-worker?nodeWorker';
import os from 'node:os';
import { type ShardReply, type ShardRequest } from './encounter-shard';
import { type Worker } from 'node:worker_threads';

/** Every core but one, which stays free for the windows; at least one, at most eight. */
const WORKER_COUNT = Math.max(1, Math.min(8, os.availableParallelism() - 1));

class EncounterWorker {
  private readonly worker: Worker;

  private nextId = 0;

  /** How long the worker spent on its latest request, for the timing logs. */
  lastMs = 0;

  private readonly pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (err: Error) => void }
  >();

  constructor(private readonly onFailure: () => void) {
    this.worker = createEncounterWorker({});
    this.worker.unref();
    this.worker.on('message', (message: ShardReply) => {
      const call = this.pending.get(message.id);
      this.pending.delete(message.id);
      if ('error' in message) {
        call?.reject(new Error(`encounter worker: ${message.error}`));
      } else {
        this.lastMs = message.ms;
        call?.resolve(message.result);
      }
    });
    // only the error's name: its message can quote the patient data that failed
    this.worker.on('error', (err: Error) => this.fail(err?.name ?? 'Error'));
    this.worker.on('exit', (code: number) => this.fail(`exited with ${code}`));
  }

  call<T>(request: ShardRequest, transfer: ArrayBuffer[]): Promise<T> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.worker.postMessage({ id, request }, transfer);
    });
  }

  private fail(reason: string) {
    for (const { reject } of this.pending.values()) {
      reject(new Error(`encounter worker ${reason}`));
    }
    this.pending.clear();
    this.onFailure();
  }

  terminate() {
    this.worker.removeAllListeners();
    this.worker.terminate().catch(() => {});
  }
}

/** Which worker holds a file, and the modification time and size of what it holds. */
interface Holding {
  worker: number;
  mtimeMs: number;
  size: number;
}

export class EncounterPool {
  private workers: EncounterWorker[] = [];

  private readonly holdings = new Map<string, Holding>();

  get size() {
    return WORKER_COUNT;
  }

  /** Sends the request to one worker, moving the transfer list's buffers to it. */
  call<T>(worker: number, request: ShardRequest, transfer: ArrayBuffer[] = []): Promise<T> {
    if (!this.workers.length) {
      this.workers = Array.from(
        { length: WORKER_COUNT },
        () => new EncounterWorker(() => this.reset()),
      );
    }
    return this.workers[worker].call<T>(request, transfer);
  }

  /** The slowest and fastest worker's time on its latest request, for the timing logs. */
  spread() {
    const ms = this.workers.map((worker) => Math.round(worker.lastMs));
    return `${Math.max(...ms)}-${Math.min(...ms)}ms`;
  }

  /** Whether a worker holds the file as it is now. */
  holds(file: string, mtimeMs: number, size: number) {
    const holding = this.holdings.get(file);
    return holding !== undefined && holding.mtimeMs === mtimeMs && holding.size === size;
  }

  /** The worker that holds the file, or else the one holding the fewest bytes. */
  workerFor(file: string) {
    const holding = this.holdings.get(file);
    if (holding) {
      return holding.worker;
    }
    const bytes = new Array<number>(WORKER_COUNT).fill(0);
    for (const { worker, size } of this.holdings.values()) {
      bytes[worker] += size;
    }
    return bytes.indexOf(Math.min(...bytes));
  }

  record(file: string, holding: Holding) {
    this.holdings.set(file, holding);
  }

  /** Forgets every file but these, as the workers do when told to keep them. */
  keepOnly(files: readonly string[]) {
    const keep = new Set(files);
    for (const file of this.holdings.keys()) {
      if (!keep.has(file)) this.holdings.delete(file);
    }
  }

  /** The files in the given order, grouped by the worker holding each. */
  byWorker(files: readonly string[]): string[][] {
    const groups = Array.from({ length: WORKER_COUNT }, () => [] as string[]);
    for (const file of files) {
      groups[this.workerFor(file)].push(file);
    }
    return groups;
  }

  /** Stops the workers and forgets what they held, as an app restart does. */
  reset() {
    for (const worker of this.workers) {
      worker.terminate();
    }
    this.workers = [];
    this.holdings.clear();
  }
}
