import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

const MAX_COLLISION_RETRIES = 50;

@Injectable()
export class CustomerCodeGeneratorService {
  /**
   * Formats a positive sequence integer into CUST-00001 (expanding naturally beyond 99,999).
   */
  formatCode(seq: number): string {
    return `CUST-${String(seq).padStart(5, '0')}`;
  }

  /**
   * Generates the next organization-scoped sequential customerCode (e.g. CUST-00001)
   * safely under a PostgreSQL transaction advisory lock with bounded collision retry.
   */
  async generateNextCode(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<string> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('cust_code:' || ${organizationId}))`;

    for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
      // Ensure sms_organization_settings row exists (even on newly onboarded orgs) and advance counter atomically.
      // When inserting a missing settings row for the first time, initialize past any existing CUST-NNNNN codes.
      const existingSettings = await tx.sms_organizationSettings.findUnique({
        where: { organizationId },
        select: { id: true, customerCodeSeq: true },
      });

      let nextSeq: number;
      if (!existingSettings) {
        const maxRows = await tx.$queryRaw<Array<{ max_seq: number }>>`
          SELECT COALESCE(
            MAX(CAST((regexp_match("customerCode", '^CUST-([0-9]{1,9})$'))[1] AS INTEGER)),
            0
          ) AS max_seq
          FROM "sms_customers"
          WHERE "organizationId" = ${organizationId}::uuid
            AND "customerCode" ~ '^CUST-[0-9]{1,9}$'
        `;
        const baseSeq = Number(maxRows?.[0]?.max_seq ?? 0);
        nextSeq = baseSeq + 1;
        await tx.sms_organizationSettings.create({
          data: {
            id: randomUUID(),
            organizationId,
            customerCodeSeq: nextSeq,
          },
        });
      } else {
        const updated = await tx.sms_organizationSettings.update({
          where: { organizationId },
          data: { customerCodeSeq: { increment: 1 } },
          select: { customerCodeSeq: true },
        });
        nextSeq = updated.customerCodeSeq;
      }

      const candidate = this.formatCode(nextSeq);
      const collision = await tx.sms_customers.findUnique({
        where: {
          organizationId_customerCode: {
            organizationId,
            customerCode: candidate,
          },
        },
        select: { id: true },
      });

      if (!collision) {
        return candidate;
      }
    }

    throw new ConflictException({
      code: 'CUSTOMER_CODE_GENERATION_FAILED',
      message: 'Unable to allocate a unique customer code after repeated retries',
    });
  }
}
