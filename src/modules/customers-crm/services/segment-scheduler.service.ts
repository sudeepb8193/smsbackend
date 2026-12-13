import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { sms_activeInactive, sms_customerSegments_type } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as os from 'os';
import { PrismaService } from '../../../database/prisma.service';
import { SegmentsService } from './segments.service';

const JOB_KEY_SEGMENT_RECALC = 'crm_dynamic_segment_recalc';
const DEFAULT_LEASE_SECONDS = 120;
const MAX_ATTEMPTS = 3;

@Injectable()
export class SegmentSchedulerService {
  private readonly logger = new Logger(SegmentSchedulerService.name);
  private readonly instanceId = `${os.hostname()}:${process.pid}`;

  constructor(
    private readonly prisma: PrismaService,
    private readonly segmentsService: SegmentsService,
  ) {}

  private getOrgLocalDateAndHour(timezone: string): { orgDate: string; orgHour: number } {
    const now = new Date();
    try {
      const dateFmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone || 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      const hourFmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone || 'Asia/Kolkata',
        hour: '2-digit',
        hour12: false,
      });
      return {
        orgDate: dateFmt.format(now),
        orgHour: Number(hourFmt.format(now)) % 24,
      };
    } catch {
      return {
        orgDate: now.toISOString().slice(0, 10),
        orgHour: now.getUTCHours(),
      };
    }
  }

  /**
   * Runs hourly across active organizations and executes daily dynamic-segment recalculation
   * at 02:00 organization local time with DB fenced-lease coordination (at-least-once safe).
   */
  @Cron(CronExpression.EVERY_HOUR)
  async handleScheduledSegmentRecalculation() {
    const orgs = await this.prisma.sms_organizations.findMany({
      where: { status: 'active', deletedAt: null },
      select: {
        id: true,
        organizationSettings: { select: { timezone: true } },
      },
    });

    for (const org of orgs) {
      const tz = org.organizationSettings?.timezone || 'Asia/Kolkata';
      const { orgDate, orgHour } = this.getOrgLocalDateAndHour(tz);
      if (orgHour !== 2) continue;

      const runWindowKey = `${org.id}:${orgDate}`;
      try {
        await this.executeWithFencedLease(org.id, runWindowKey);
      } catch (err) {
        this.logger.warn(
          `Scheduled segment recalculation error for org=${org.id} window=${runWindowKey}: ${String(err)}`,
        );
      }
    }
  }

  async acquireLease(
    organizationId: string,
    runWindowKey: string,
    leaseSeconds = DEFAULT_LEASE_SECONDS,
  ): Promise<{ id: string; leaseToken: string; fencingGeneration: bigint } | null> {
    const candidateId = randomUUID();
    const candidateToken = randomUUID();
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; leaseToken: string; fencingGeneration: bigint }>
    >`
      INSERT INTO "sms_crmScheduledJobRuns" (
        "id",
        "jobKey",
        "runWindowKey",
        "organizationId",
        "status",
        "lockedByInstance",
        "leaseToken",
        "fencingGeneration",
        "leaseExpiresAt",
        "attempts",
        "startedAt"
      )
      VALUES (
        ${candidateId}::uuid,
        ${JOB_KEY_SEGMENT_RECALC},
        ${runWindowKey},
        ${organizationId}::uuid,
        'running'::"sms_crmScheduledJobRuns_status",
        ${this.instanceId},
        ${candidateToken}::uuid,
        1,
        NOW() + (${leaseSeconds} * INTERVAL '1 second'),
        1,
        NOW()
      )
      ON CONFLICT ("jobKey", "runWindowKey")
      DO UPDATE SET
        "lockedByInstance" = EXCLUDED."lockedByInstance",
        "leaseToken" = EXCLUDED."leaseToken",
        "fencingGeneration" = "sms_crmScheduledJobRuns"."fencingGeneration" + 1,
        "leaseExpiresAt" = EXCLUDED."leaseExpiresAt",
        "status" = 'running'::"sms_crmScheduledJobRuns_status",
        "attempts" = "sms_crmScheduledJobRuns"."attempts" + 1,
        "errorMessage" = NULL,
        "startedAt" = NOW(),
        "finishedAt" = NULL
      WHERE (
        ("sms_crmScheduledJobRuns"."status" = 'failed'::"sms_crmScheduledJobRuns_status"
          AND "sms_crmScheduledJobRuns"."attempts" < ${MAX_ATTEMPTS})
        OR
        ("sms_crmScheduledJobRuns"."status" = 'running'::"sms_crmScheduledJobRuns_status"
          AND "sms_crmScheduledJobRuns"."leaseExpiresAt" < NOW()
          AND "sms_crmScheduledJobRuns"."attempts" < ${MAX_ATTEMPTS})
      )
      RETURNING "id", "leaseToken", "fencingGeneration"
    `;
    return rows[0] ?? null;
  }

  async renewLease(
    jobRunId: string,
    leaseToken: string,
    fencingGeneration: bigint,
    leaseSeconds = DEFAULT_LEASE_SECONDS,
  ): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE "sms_crmScheduledJobRuns"
      SET "leaseExpiresAt" = NOW() + (${leaseSeconds} * INTERVAL '1 second')
      WHERE "id" = ${jobRunId}::uuid
        AND "leaseToken" = ${leaseToken}::uuid
        AND "fencingGeneration" = ${fencingGeneration}::bigint
        AND "status" = 'running'::"sms_crmScheduledJobRuns_status"
        AND "leaseExpiresAt" > NOW()
    `;
    return updated === 1;
  }

  async completeLease(
    jobRunId: string,
    leaseToken: string,
    fencingGeneration: bigint,
  ): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE "sms_crmScheduledJobRuns"
      SET "status" = 'succeeded'::"sms_crmScheduledJobRuns_status",
          "finishedAt" = NOW()
      WHERE "id" = ${jobRunId}::uuid
        AND "leaseToken" = ${leaseToken}::uuid
        AND "fencingGeneration" = ${fencingGeneration}::bigint
        AND "status" = 'running'::"sms_crmScheduledJobRuns_status"
        AND "leaseExpiresAt" > NOW()
    `;
    return updated === 1;
  }

  async failLease(
    jobRunId: string,
    leaseToken: string,
    fencingGeneration: bigint,
    errorMessage: string,
  ): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE "sms_crmScheduledJobRuns"
      SET "status" = CASE
            WHEN "attempts" >= ${MAX_ATTEMPTS} THEN 'failed_exhausted'::"sms_crmScheduledJobRuns_status"
            ELSE 'failed'::"sms_crmScheduledJobRuns_status"
          END,
          "errorMessage" = ${errorMessage.slice(0, 500)},
          "finishedAt" = NOW()
      WHERE "id" = ${jobRunId}::uuid
        AND "leaseToken" = ${leaseToken}::uuid
        AND "fencingGeneration" = ${fencingGeneration}::bigint
        AND "status" = 'running'::"sms_crmScheduledJobRuns_status"
        AND "leaseExpiresAt" > NOW()
    `;
    return updated === 1;
  }

  async executeWithFencedLease(organizationId: string, runWindowKey: string) {
    const lease = await this.acquireLease(organizationId, runWindowKey);
    if (!lease) {
      return { acquired: false, recalculatedSegments: 0 };
    }

    let recalculatedSegments = 0;
    try {
      const segments = await this.prisma.sms_customerSegments.findMany({
        where: {
          organizationId,
          deletedAt: null,
          status: sms_activeInactive.active,
          segmentType: sms_customerSegments_type.dynamic_rule,
        },
        select: { id: true },
      });

      for (const seg of segments) {
        const renewed = await this.renewLease(
          lease.id,
          lease.leaseToken,
          lease.fencingGeneration,
        );
        if (!renewed) {
          return { acquired: true, leaseLost: true, recalculatedSegments };
        }
        await this.segmentsService.recalculateSegment(
          organizationId,
          seg.id,
          null,
          undefined,
          {
            jobRunId: lease.id,
            leaseToken: lease.leaseToken,
            fencingGeneration: lease.fencingGeneration,
          },
        );
        recalculatedSegments++;
      }

      const completed = await this.completeLease(
        lease.id,
        lease.leaseToken,
        lease.fencingGeneration,
      );
      return { acquired: true, leaseLost: !completed, recalculatedSegments };
    } catch (err) {
      await this.failLease(
        lease.id,
        lease.leaseToken,
        lease.fencingGeneration,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }
}
