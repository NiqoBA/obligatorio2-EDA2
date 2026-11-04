import type { DbExecutor } from "@/db/client";
import { auditLogs } from "@/db/schema";

export interface AuditEntry {
  organizationId: string | null;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  marketId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

/**
 * Append an audit record. Call inside the same transaction as the change it
 * describes so that the change and its audit trail commit (or fail) together.
 */
export async function recordAudit(executor: DbExecutor, entry: AuditEntry): Promise<void> {
  await executor.insert(auditLogs).values({
    organizationId: entry.organizationId,
    actorId: entry.actorId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    marketId: entry.marketId ?? null,
    metadata: entry.metadata ?? null,
    ipAddress: entry.ipAddress ?? null,
  });
}
