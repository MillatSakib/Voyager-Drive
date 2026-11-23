import { ObjectId } from "mongodb";
import { collections, AuditLogDoc } from "./db";

export interface LogAuditParams {
  actor: {
    type: "user" | "share" | "system";
    id?: string;
    email?: string;
  };
  action: string;
  nodeId?: ObjectId;
  shareId?: ObjectId;
  ip?: string;
  uaHash?: string;
  outcome: "ok" | "denied" | "error";
  meta?: Record<string, unknown>;
}

export async function logAudit(params: LogAuditParams): Promise<void> {
  try {
    const auditLogsCol = await collections.auditLogs();
    const doc: AuditLogDoc = {
      _id: new ObjectId(),
      ts: new Date(),
      actor: params.actor,
      action: params.action,
      nodeId: params.nodeId,
      shareId: params.shareId,
      ip: params.ip,
      uaHash: params.uaHash,
      outcome: params.outcome,
      meta: params.meta,
    };
    await auditLogsCol.insertOne(doc);
  } catch (err) {
    // Non-fatal logging failure: never crash the core request
    console.error("Failed to write audit log:", err);
  }
}
