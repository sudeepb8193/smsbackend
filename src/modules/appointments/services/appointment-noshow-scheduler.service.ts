import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { sms_appointments_status } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AppointmentLifecycleService } from './appointment-lifecycle.service';

const DEFAULT_GRACE_PERIOD_MINUTES = 15;

@Injectable()
export class AppointmentNoShowSchedulerService {
  private readonly logger = new Logger(AppointmentNoShowSchedulerService.name);
  private isRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycleService: AppointmentLifecycleService,
  ) {}

  /**
   * Batch automated No-Show processor running every 5 minutes.
   * Evaluates each pending/confirmed appointment against its own branch's configured
   * grace period from its actual scheduled `startTime` (never an end-of-day sweep).
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleAutomatedNoShows(): Promise<{ processedCount: number }> {
    if (this.isRunning) {
      return { processedCount: 0 };
    }
    this.isRunning = true;
    let processedCount = 0;

    try {
      processedCount = await this.processExpiredGracePeriodAppointments();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Automated no-show batch failed: ${msg}`);
    } finally {
      this.isRunning = false;
    }

    return { processedCount };
  }

  /**
   * Publicly callable batch sweep (for deterministic unit/integration testing and manual triggers).
   */
  async processExpiredGracePeriodAppointments(
    now: Date = new Date(),
  ): Promise<number> {
    // Load active branches with their configured grace period
    const branches = await this.prisma.sms_branches.findMany({
      where: {
        deletedAt: null,
        status: 'active',
        organization: { status: 'active', deletedAt: null },
      },
      select: {
        id: true,
        organizationId: true,
        branchSettings: { select: { noShowGracePeriodMinutes: true } },
      },
    });

    let processedCount = 0;

    for (const branch of branches) {
      const graceMinutes =
        branch.branchSettings?.noShowGracePeriodMinutes ??
        DEFAULT_GRACE_PERIOD_MINUTES;
      const cutoffInstant = new Date(now.getTime() - graceMinutes * 60000);

      const candidates = await this.prisma.sms_appointments.findMany({
        where: {
          organizationId: branch.organizationId,
          branchId: branch.id,
          status: {
            in: [
              sms_appointments_status.pending,
              sms_appointments_status.confirmed,
            ],
          },
          startTime: { lte: cutoffInstant },
          cancellation: { is: null },
        },
        take: 100,
        orderBy: { startTime: 'asc' },
        select: { id: true },
      });

      for (const candidate of candidates) {
        try {
          const res = await this.prisma.$transaction(
            async (tx) =>
              this.lifecycleService.executeNoShowInTx(tx, {
                organizationId: branch.organizationId,
                appointmentId: candidate.id,
                actorUserId: null, // System-triggered automated no-show
                notes: `Automatically marked no-show after ${graceMinutes}-minute grace period expired`,
                hasValidPaymentMethod: false,
              }),
            { maxWait: 5000, timeout: 10000 },
          );
          if (res.processed) {
            processedCount++;
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Skipped auto no-show for appointment ${candidate.id}: ${msg}`,
          );
        }
      }
    }

    return processedCount;
  }
}
