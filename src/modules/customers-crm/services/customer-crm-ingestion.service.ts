import { BadRequestException, Injectable } from '@nestjs/common';
import {
  Prisma,
  sms_customerTimelineEvents_sensitivityTier,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  CrmMetricsDelta,
  ICustomerCrmIngestionService,
  RecordCrmEventInput,
  VoidCrmSourceEventInput,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';

@Injectable()
export class CustomerCrmIngestionService implements ICustomerCrmIngestionService {
  /**
   * Transaction-participating idempotent timeline event recorder.
   * Uses PostgreSQL ON CONFLICT DO NOTHING so replay keys never abort the caller transaction.
   */
  async recordEventInTx(
    tx: Prisma.TransactionClient,
    input: RecordCrmEventInput,
  ): Promise<{ inserted: boolean; id?: string }> {
    const sensitivityTier =
      input.sensitivityTier ?? sms_customerTimelineEvents_sensitivityTier.operational;
    const isPortalEligible = input.isPortalEligible ?? false;
    const eventSummary = input.eventSummary.trim().slice(0, 255);

    let eventAmountStr: string | null = null;
    let currencyCode: string | null = null;
    let currencyDecimalPlaces: number | null = null;

    if (input.eventAmount !== null && input.eventAmount !== undefined) {
      if (!input.currencyCode || !/^[A-Z]{3}$/.test(input.currencyCode.trim().toUpperCase())) {
        throw new BadRequestException({
          code: 'INVALID_EVENT_CURRENCY',
          message: 'Valid 3-letter currencyCode is required whenever eventAmount is provided.',
        });
      }
      currencyDecimalPlaces = CommonMoneyUtil.assertSupportedDecimals(
        input.currencyDecimalPlaces ?? 2,
      );
      currencyCode = input.currencyCode.trim().toUpperCase();
      const minor = CommonMoneyUtil.decimalToMinorUnits(
        input.eventAmount,
        currencyDecimalPlaces,
      );
      eventAmountStr = CommonMoneyUtil.minorUnitsToDecimalString(minor, currencyDecimalPlaces);
    }

    const newId = randomUUID();
    const metadataJson =
      input.metadata === undefined || input.metadata === null
        ? null
        : JSON.stringify(input.metadata);

    const insertedRows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "sms_customerTimelineEvents" (
        "id",
        "organizationId",
        "customerId",
        "branchId",
        "eventType",
        "eventCategory",
        "sensitivityTier",
        "isPortalEligible",
        "eventSourceModule",
        "sourceRecordId",
        "idempotencyKey",
        "eventSummary",
        "eventAmount",
        "currencyCode",
        "currencyDecimalPlaces",
        "metadata",
        "occurredAt",
        "isVoided",
        "voidedAt",
        "voidReason",
        "actorUserId",
        "createdAt"
      )
      VALUES (
        ${newId}::uuid,
        ${input.organizationId}::uuid,
        ${input.customerId}::uuid,
        ${input.branchId ?? null}::uuid,
        ${input.eventType}::"sms_customerTimelineEvents_eventType",
        ${input.eventCategory}::"sms_customerTimelineEvents_category",
        ${sensitivityTier}::"sms_customerTimelineEvents_sensitivityTier",
        ${isPortalEligible},
        ${input.eventSourceModule},
        ${input.sourceRecordId ?? null}::uuid,
        ${input.idempotencyKey.trim()},
        ${eventSummary},
        ${eventAmountStr}::numeric,
        ${currencyCode}::char(3),
        ${currencyDecimalPlaces}::smallint,
        ${metadataJson}::jsonb,
        ${input.occurredAt},
        ${Boolean(input.isVoided)},
        ${input.voidedAt ?? null},
        ${input.voidReason ? input.voidReason.trim().slice(0, 255) : null},
        ${input.actorUserId ?? null}::uuid,
        NOW()
      )
      ON CONFLICT ("organizationId", "idempotencyKey") DO NOTHING
      RETURNING "id"
    `;

    const inserted = insertedRows.length > 0;

    if (inserted && input.metricsDelta) {
      await this.applyMetricsDeltaInTx(
        tx,
        input.organizationId,
        input.customerId,
        input.metricsDelta,
      );
    }

    return {
      inserted,
      id: inserted ? insertedRows[0].id : undefined,
    };
  }

  /**
   * Marks source timeline event(s) voided preserving chronological visibility and writes an audit trail.
   */
  async markSourceEventVoidedInTx(
    tx: Prisma.TransactionClient,
    input: VoidCrmSourceEventInput,
  ): Promise<{ updatedCount: number }> {
    const cleanReason = input.voidReason.trim().slice(0, 255);
    const updated = await tx.sms_customerTimelineEvents.updateMany({
      where: {
        organizationId: input.organizationId,
        eventSourceModule: input.eventSourceModule,
        sourceRecordId: input.sourceRecordId,
        ...(input.eventType ? { eventType: input.eventType } : {}),
        isVoided: false,
      },
      data: {
        isVoided: true,
        voidedAt: input.voidedAt,
        voidReason: cleanReason,
      },
    });

    if (updated.count > 0) {
      await ResourceAccessHelper.recordAuditLog(
        tx,
        input.organizationId,
        input.actorUserId ?? undefined,
        'TIMELINE_EVENT_VOIDED',
        { sourceRecordId: input.sourceRecordId, eventSourceModule: input.eventSourceModule },
        {
          sourceRecordId: input.sourceRecordId,
          eventType: input.eventType ?? null,
          voidReason: cleanReason,
          voidedCount: updated.count,
        },
      );
    }

    return { updatedCount: updated.count };
  }

  /**
   * Race-safe incremental lifetime metric delta updater using exact BigInt minor units.
   */
  async applyMetricsDeltaInTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId: string,
    delta: CrmMetricsDelta,
  ): Promise<void> {
    const scale = CommonMoneyUtil.assertSupportedDecimals(delta.currencyDecimalPlaces);
    const currencyCode = delta.currencyCode.trim().toUpperCase();

    // Ensure row exists idempotently before row-locking FOR UPDATE
    await tx.$executeRaw`
      INSERT INTO "sms_customerLifetimeMetrics" (
        "id", "organizationId", "customerId", "currencyCode", "currencyDecimalPlaces",
        "lastRecalculatedAt", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()}::uuid,
        ${organizationId}::uuid,
        ${customerId}::uuid,
        ${currencyCode}::char(3),
        ${scale}::smallint,
        NOW(),
        NOW(),
        NOW()
      )
      ON CONFLICT ("customerId", "organizationId") DO NOTHING
    `;

    const lockedRows = await tx.$queryRaw<
      Array<{
        id: string;
        currencyDecimalPlaces: number;
        firstVisitDate: Date | null;
        lastVisitDate: Date | null;
        totalVisits: number;
        totalAppointmentsCompleted: number;
        totalAppointmentsCancelled: number;
        totalAppointmentsNoShow: number;
        grossSpendAmount: Prisma.Decimal;
        totalRefundedAmount: Prisma.Decimal;
        totalSpendAmount: Prisma.Decimal;
        settledFinancialTxCount: number;
        activePaidTxCount: number;
      }>
    >`
      SELECT "id", "currencyDecimalPlaces", "firstVisitDate", "lastVisitDate",
             "totalVisits", "totalAppointmentsCompleted", "totalAppointmentsCancelled",
             "totalAppointmentsNoShow", "grossSpendAmount", "totalRefundedAmount",
             "totalSpendAmount", "settledFinancialTxCount", "activePaidTxCount"
      FROM "sms_customerLifetimeMetrics"
      WHERE "customerId" = ${customerId}::uuid
        AND "organizationId" = ${organizationId}::uuid
      FOR UPDATE
    `;

    if (lockedRows.length === 0) return;
    const row = lockedRows[0];
    const rowDecimals = CommonMoneyUtil.assertSupportedDecimals(row.currencyDecimalPlaces);

    const prevGross = CommonMoneyUtil.decimalToMinorUnits(row.grossSpendAmount, rowDecimals);
    const prevRefunded = CommonMoneyUtil.decimalToMinorUnits(row.totalRefundedAmount, rowDecimals);
    const prevNet = CommonMoneyUtil.decimalToMinorUnits(row.totalSpendAmount, rowDecimals);

    let nextGross = prevGross + (delta.grossSpendDeltaMinor ?? 0n);
    let nextRefunded = prevRefunded + (delta.refundedDeltaMinor ?? 0n);
    let nextNet = prevNet + (delta.netSpendDeltaMinor ?? 0n);

    if (nextGross < 0n) nextGross = 0n;
    if (nextRefunded < 0n) nextRefunded = 0n;
    if (nextNet < 0n) nextNet = 0n;

    const nextSettled = Math.max(0, row.settledFinancialTxCount + (delta.settledTxCountDelta ?? 0));
    const nextActivePaid = Math.min(
      nextSettled,
      Math.max(0, row.activePaidTxCount + (delta.activePaidTxCountDelta ?? 0)),
    );
    const nextAvgMinor = CommonMoneyUtil.computeRoundedAverageMinorUnits(nextNet, nextActivePaid);

    const nextVisits = Math.max(0, row.totalVisits + (delta.visitDelta ?? 0));
    const nextCompleted = Math.max(
      0,
      row.totalAppointmentsCompleted + (delta.completedApptDelta ?? 0),
    );
    const nextCancelled = Math.max(
      0,
      row.totalAppointmentsCancelled + (delta.cancelledApptDelta ?? 0),
    );
    const nextNoShow = Math.max(0, row.totalAppointmentsNoShow + (delta.noShowApptDelta ?? 0));

    let nextFirstVisit = row.firstVisitDate;
    let nextLastVisit = row.lastVisitDate;
    if (delta.visitDate) {
      if (!nextFirstVisit || delta.visitDate < nextFirstVisit) {
        nextFirstVisit = delta.visitDate;
      }
      if (!nextLastVisit || delta.visitDate > nextLastVisit) {
        nextLastVisit = delta.visitDate;
      }
    }

    await tx.sms_customerLifetimeMetrics.update({
      where: { id: row.id },
      data: {
        currencyCode,
        currencyDecimalPlaces: rowDecimals,
        firstVisitDate: nextFirstVisit,
        lastVisitDate: nextLastVisit,
        totalVisits: nextVisits,
        totalAppointmentsCompleted: nextCompleted,
        totalAppointmentsCancelled: nextCancelled,
        totalAppointmentsNoShow: nextNoShow,
        grossSpendAmount: new Prisma.Decimal(
          CommonMoneyUtil.minorUnitsToDecimalString(nextGross, rowDecimals),
        ),
        totalRefundedAmount: new Prisma.Decimal(
          CommonMoneyUtil.minorUnitsToDecimalString(nextRefunded, rowDecimals),
        ),
        totalSpendAmount: new Prisma.Decimal(
          CommonMoneyUtil.minorUnitsToDecimalString(nextNet, rowDecimals),
        ),
        settledFinancialTxCount: nextSettled,
        activePaidTxCount: nextActivePaid,
        averageTicketAmount: new Prisma.Decimal(
          CommonMoneyUtil.minorUnitsToDecimalString(nextAvgMinor, rowDecimals),
        ),
        lastRecalculatedAt: new Date(),
      },
    });
  }
}
