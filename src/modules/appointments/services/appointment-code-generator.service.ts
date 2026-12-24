import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

const MAX_COLLISION_RETRIES = 50;

@Injectable()
export class AppointmentCodeGeneratorService {
  formatCode(year: number, seq: number): string {
    return `APT-${year}-${String(seq).padStart(4, '0')}`;
  }

  /**
   * Generates a concurrency-safe, organization-and-year-scoped appointment reference
   * (e.g., APT-2026-0001) inside a PostgreSQL transaction using an advisory lock
   * and atomic sequence tracking on sms_organization_settings.
   */
  async generateNextCode(
    tx: Prisma.TransactionClient,
    organizationId: string,
    year: number,
  ): Promise<string> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('appt_code:' || ${organizationId} || ':' || ${String(year)}))`;

    for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
      const settings = await tx.sms_organizationSettings.findUnique({
        where: { organizationId },
        select: {
          id: true,
          appointmentCodeSeq: true,
          appointmentCodeYear: true,
        },
      });

      let nextSeq: number;
      const yearPrefixPattern = `^APT-${year}-[0-9]{1,9}$`;

      if (!settings) {
        const maxRows = await tx.$queryRaw<Array<{ max_seq: number }>>`
          SELECT COALESCE(
            MAX(CAST((regexp_match("appointmentCode", ${yearPrefixPattern}))[1] AS INTEGER)),
            0
          ) AS max_seq
          FROM "sms_appointments"
          WHERE "organizationId" = ${organizationId}::uuid
            AND "appointmentCode" ~ ${yearPrefixPattern}
        `;
        // Use explicit regex capture for the trailing digits
        const digitsRows = await tx.$queryRaw<Array<{ max_seq: number }>>`
          SELECT COALESCE(
            MAX(CAST(split_part("appointmentCode", '-', 3) AS INTEGER)),
            0
          ) AS max_seq
          FROM "sms_appointments"
          WHERE "organizationId" = ${organizationId}::uuid
            AND "appointmentCode" ~ ${yearPrefixPattern}
        `;
        const baseSeq = Math.max(
          Number(maxRows?.[0]?.max_seq ?? 0),
          Number(digitsRows?.[0]?.max_seq ?? 0),
        );
        nextSeq = baseSeq + 1;
        await tx.sms_organizationSettings.create({
          data: {
            id: randomUUID(),
            organizationId,
            appointmentCodeSeq: nextSeq,
            appointmentCodeYear: year,
          },
        });
      } else if (settings.appointmentCodeYear !== year) {
        const digitsRows = await tx.$queryRaw<Array<{ max_seq: number }>>`
          SELECT COALESCE(
            MAX(CAST(split_part("appointmentCode", '-', 3) AS INTEGER)),
            0
          ) AS max_seq
          FROM "sms_appointments"
          WHERE "organizationId" = ${organizationId}::uuid
            AND "appointmentCode" ~ ${yearPrefixPattern}
        `;
        nextSeq = Number(digitsRows?.[0]?.max_seq ?? 0) + 1;
        await tx.sms_organizationSettings.update({
          where: { organizationId },
          data: {
            appointmentCodeSeq: nextSeq,
            appointmentCodeYear: year,
          },
        });
      } else {
        const updated = await tx.sms_organizationSettings.update({
          where: { organizationId },
          data: { appointmentCodeSeq: { increment: 1 } },
          select: { appointmentCodeSeq: true },
        });
        nextSeq = updated.appointmentCodeSeq;
      }

      const candidate = this.formatCode(year, nextSeq);
      const collision = await tx.sms_appointments.findUnique({
        where: {
          organizationId_appointmentCode: {
            organizationId,
            appointmentCode: candidate,
          },
        },
        select: { id: true },
      });

      if (!collision) {
        return candidate;
      }
    }

    throw new ConflictException({
      code: 'APPOINTMENT_CODE_GENERATION_FAILED',
      message: 'Unable to allocate a unique appointment reference code after repeated retries.',
    });
  }
}
