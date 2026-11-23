import { ChunkStore } from "./ChunkStore";
import { R2ChunkStore } from "./r2";
import { MemoryChunkStore } from "./memory";
import { FsChunkStore } from "./fs";
import { env } from "../env";

let defaultStore: ChunkStore | null = null;

export function getChunkStore(): ChunkStore {
  if (defaultStore) return defaultStore;

  if (env.STORAGE_DRIVER === "r2") {
    defaultStore = new R2ChunkStore();
  } else if (env.STORAGE_DRIVER === "fs") {
    defaultStore = new FsChunkStore();
  } else {
    defaultStore = new MemoryChunkStore();
  }

  return defaultStore;
}

export function setChunkStore(store: ChunkStore): void {
  defaultStore = store;
}
