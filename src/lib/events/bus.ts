import { EventEmitter } from "events";

export interface ClusterEvent {
  type: "chunk.stored" | "chunk.corrupt" | "chunk.healed" | "chunk.missing" | "bucket.probe" | "scan.progress";
  data: Record<string, any>;
  ts: number;
}

class EventBus extends EventEmitter {
  emitClusterEvent(event: Omit<ClusterEvent, "ts">) {
    this.emit("cluster_event", { ...event, ts: Date.now() });
  }
}

export const clusterBus = new EventBus();
clusterBus.setMaxListeners(100);
