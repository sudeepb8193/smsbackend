import { Injectable, Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';

export interface PackageAuditEntry {
  organizationId: string;
  performedById?: string | null;
  action: string;
  entityId?: string;
  oldValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
  ipAddress?: string | null;
}

@Injectable()
export class PackageAuditService {
  private readonly logger = new Logger(PackageAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Appends an immutable audit record to sms_auditLogs inside the active transaction or client.
   */
  async record(
    entry: PackageAuditEntry,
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
      // If called inside a transaction, rethrow so audit integrity is never silently broken
      if (tx) {
        throw err;
      }
      this.logger.warn(`Failed to write audit log (${entry.action}): ${String(err)}`);
    }
  }
}
