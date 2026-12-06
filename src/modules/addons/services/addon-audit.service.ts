import { Injectable, Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';

export interface AddonAuditEntry {
  organizationId: string;
  performedById?: string | null;
  action: string;
  entityId?: string;
  oldValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
  ipAddress?: string | null;
}

@Injectable()
export class AddonAuditService {
  private readonly logger = new Logger(AddonAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Appends an immutable audit entry to sms_auditLogs.
   * When invoked inside a Prisma transaction (`tx`), errors are always rethrown
   * so transaction atomicity is never silently violated.
   */
  async record(
    entry: AddonAuditEntry,
    tx?: Prisma.TransactionClient | PrismaClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    try {
      await client.sms_auditLogs.create({
        data: {
          organizationId: entry.organizationId,
          performedById: entry.performedById ?? null,
          action: entry.action,
          oldValue: (entry.oldValue
            ? {
                ...(entry.entityId ? { entityId: entry.entityId } : {}),
                ...entry.oldValue,
              }
            : entry.entityId
              ? { entityId: entry.entityId }
              : Prisma.JsonNull) as Prisma.InputJsonValue,
          newValue: (entry.newValue
            ? {
                ...(entry.entityId ? { entityId: entry.entityId } : {}),
                ...entry.newValue,
              }
            : Prisma.JsonNull) as Prisma.InputJsonValue,
          ipAddress: entry.ipAddress ?? null,
        },
      });
    } catch (err) {
      if (tx) {
        throw err;
      }
      this.logger.warn(
        `Failed to record add-on audit log (${entry.action}): ${String(err)}`,
      );
      throw err;
    }
  }
}
