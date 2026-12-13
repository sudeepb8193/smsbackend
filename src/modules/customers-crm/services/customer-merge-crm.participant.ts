import { Injectable } from '@nestjs/common';
import {
  Prisma,
  sms_customerFavorites_source,
  sms_customerFavorites_type,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
} from '@prisma/client';
import { ICustomerMergeParticipant } from '../../../common/contracts/customer-crm-ingestion.contract';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';
import { CustomerCrmIngestionService } from './customer-crm-ingestion.service';
import { SegmentsService } from './segments.service';

@Injectable()
export class CustomerMergeCrmParticipant implements ICustomerMergeParticipant {
  constructor(
    private readonly ingestionService: CustomerCrmIngestionService,
    private readonly segmentsService: SegmentsService,
  ) {}

  async onCustomerMergeInTx(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      survivingCustomerId: string;
      mergedCustomerId: string;
      mergedById: string | null;
      mergedAt: Date;
      mergeLogId: string;
    },
  ): Promise<void> {
    const {
      organizationId,
      survivingCustomerId,
      mergedCustomerId,
      mergedById,
      mergedAt,
      mergeLogId,
    } = params;

    // 1. Reassign all timeline events to the surviving customer
    await tx.sms_customerTimelineEvents.updateMany({
      where: { organizationId, customerId: mergedCustomerId },
      data: { customerId: survivingCustomerId },
    });

    // 2. Reconcile favorites collision-safely without triggering partial unique violation
    const [survivingFavs, mergedFavs] = await Promise.all([
      tx.sms_customerFavorites.findMany({
        where: { organizationId, customerId: survivingCustomerId },
      }),
      tx.sms_customerFavorites.findMany({
        where: { organizationId, customerId: mergedCustomerId },
      }),
    ]);

    const survivingByTarget = new Map<string, (typeof survivingFavs)[number]>();
    for (const sf of survivingFavs) {
      const targetKey =
        sf.favoriteType === sms_customerFavorites_type.service
          ? `service:${sf.serviceId}`
          : `staff:${sf.staffId}`;
      survivingByTarget.set(targetKey, sf);
    }

    for (const mf of mergedFavs) {
      const targetKey =
        mf.favoriteType === sms_customerFavorites_type.service
          ? `service:${mf.serviceId}`
          : `staff:${mf.staffId}`;
      const existing = survivingByTarget.get(targetKey);
      if (!existing) {
        await tx.sms_customerFavorites.update({
          where: { id: mf.id },
          data: { customerId: survivingCustomerId },
        });
      } else {
        const shouldPromoteManual =
          mf.source === sms_customerFavorites_source.manual &&
          existing.source !== sms_customerFavorites_source.manual;
        const mergedActive = mf.dismissedAt === null;
        await tx.sms_customerFavorites.update({
          where: { id: existing.id },
          data: {
            source: shouldPromoteManual
              ? sms_customerFavorites_source.manual
              : existing.source,
            bookingFrequencyCount:
              existing.bookingFrequencyCount + mf.bookingFrequencyCount,
            confirmedAt: existing.confirmedAt ?? mf.confirmedAt,
            dismissedAt:
              shouldPromoteManual || (existing.dismissedAt !== null && mergedActive)
                ? null
                : existing.dismissedAt,
          },
        });
        await tx.sms_customerFavorites.delete({ where: { id: mf.id } });
      }
    }

    // 3. Transfer segment memberships & recompute impacted segment counts
    const [survivingMemberships, mergedMemberships] = await Promise.all([
      tx.sms_customerSegmentMemberships.findMany({
        where: { organizationId, customerId: survivingCustomerId },
        select: { segmentId: true },
      }),
      tx.sms_customerSegmentMemberships.findMany({
        where: { organizationId, customerId: mergedCustomerId },
        select: { id: true, segmentId: true },
      }),
    ]);

    const survivingSegIds = new Set(survivingMemberships.map((m) => m.segmentId));
    const affectedSegmentIds = new Set<string>();

    for (const mm of mergedMemberships) {
      affectedSegmentIds.add(mm.segmentId);
      if (survivingSegIds.has(mm.segmentId)) {
        await tx.sms_customerSegmentMemberships.delete({ where: { id: mm.id } });
      } else {
        await tx.sms_customerSegmentMemberships.update({
          where: { id: mm.id },
          data: { customerId: survivingCustomerId },
        });
        survivingSegIds.add(mm.segmentId);
      }
    }

    for (const segId of affectedSegmentIds) {
      await this.segmentsService.syncSegmentSizesInTx(tx, organizationId, segId);
    }

    // 4. Consolidate sms_customerLifetimeMetrics cleanly in minor units (deterministic customerId lock order)
    const sortedPair =
      survivingCustomerId < mergedCustomerId
        ? [survivingCustomerId, mergedCustomerId]
        : [mergedCustomerId, survivingCustomerId];

    const lockedMetrics = await tx.$queryRaw<
      Array<{
        id: string;
        customerId: string;
        currencyCode: string;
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
      SELECT "id", "customerId", "currencyCode", "currencyDecimalPlaces",
             "firstVisitDate", "lastVisitDate",
             "totalVisits", "totalAppointmentsCompleted", "totalAppointmentsCancelled",
             "totalAppointmentsNoShow", "grossSpendAmount", "totalRefundedAmount",
             "totalSpendAmount", "settledFinancialTxCount", "activePaidTxCount"
      FROM "sms_customerLifetimeMetrics"
      WHERE "organizationId" = ${organizationId}::uuid
        AND "customerId" IN (${sortedPair[0]}::uuid, ${sortedPair[1]}::uuid)
      FOR UPDATE
    `;

    const sMetric = lockedMetrics.find((m) => m.customerId === survivingCustomerId);
    const mMetric = lockedMetrics.find((m) => m.customerId === mergedCustomerId);

    if (!sMetric && mMetric) {
      await tx.sms_customerLifetimeMetrics.update({
        where: { id: mMetric.id },
        data: { customerId: survivingCustomerId, lastRecalculatedAt: mergedAt },
      });
    } else if (sMetric && mMetric) {
      const decimals = CommonMoneyUtil.assertSupportedDecimals(sMetric.currencyDecimalPlaces);
      const grossMinor =
        CommonMoneyUtil.decimalToMinorUnits(sMetric.grossSpendAmount, decimals) +
        CommonMoneyUtil.decimalToMinorUnits(mMetric.grossSpendAmount, decimals);
      const refundedMinor =
        CommonMoneyUtil.decimalToMinorUnits(sMetric.totalRefundedAmount, decimals) +
        CommonMoneyUtil.decimalToMinorUnits(mMetric.totalRefundedAmount, decimals);
      const netMinor = grossMinor > refundedMinor ? grossMinor - refundedMinor : 0n;

      const settledCount = sMetric.settledFinancialTxCount + mMetric.settledFinancialTxCount;
      const activePaidCount = Math.min(
        settledCount,
        sMetric.activePaidTxCount + mMetric.activePaidTxCount,
      );
      const avgMinor = CommonMoneyUtil.computeRoundedAverageMinorUnits(
        netMinor,
        activePaidCount,
      );

      let firstVisit = sMetric.firstVisitDate;
      if (mMetric.firstVisitDate && (!firstVisit || mMetric.firstVisitDate < firstVisit)) {
        firstVisit = mMetric.firstVisitDate;
      }
      let lastVisit = sMetric.lastVisitDate;
      if (mMetric.lastVisitDate && (!lastVisit || mMetric.lastVisitDate > lastVisit)) {
        lastVisit = mMetric.lastVisitDate;
      }

      await tx.sms_customerLifetimeMetrics.update({
        where: { id: sMetric.id },
        data: {
          firstVisitDate: firstVisit,
          lastVisitDate: lastVisit,
          totalVisits: sMetric.totalVisits + mMetric.totalVisits,
          totalAppointmentsCompleted:
            sMetric.totalAppointmentsCompleted + mMetric.totalAppointmentsCompleted,
          totalAppointmentsCancelled:
            sMetric.totalAppointmentsCancelled + mMetric.totalAppointmentsCancelled,
          totalAppointmentsNoShow:
            sMetric.totalAppointmentsNoShow + mMetric.totalAppointmentsNoShow,
          grossSpendAmount: new Prisma.Decimal(
            CommonMoneyUtil.minorUnitsToDecimalString(grossMinor, decimals),
          ),
          totalRefundedAmount: new Prisma.Decimal(
            CommonMoneyUtil.minorUnitsToDecimalString(refundedMinor, decimals),
          ),
          totalSpendAmount: new Prisma.Decimal(
            CommonMoneyUtil.minorUnitsToDecimalString(netMinor, decimals),
          ),
          settledFinancialTxCount: settledCount,
          activePaidTxCount: activePaidCount,
          averageTicketAmount: new Prisma.Decimal(
            CommonMoneyUtil.minorUnitsToDecimalString(avgMinor, decimals),
          ),
          lastRecalculatedAt: mergedAt,
        },
      });
      await tx.sms_customerLifetimeMetrics.delete({ where: { id: mMetric.id } });
    }

    // 5. Record immutable profile_merged timeline event onto surviving customer
    await this.ingestionService.recordEventInTx(tx, {
      organizationId,
      customerId: survivingCustomerId,
      branchId: null,
      eventType: sms_customerTimelineEvents_eventType.profile_merged,
      eventCategory: sms_customerTimelineEvents_category.profile,
      sensitivityTier: sms_customerTimelineEvents_sensitivityTier.internal_profile,
      isPortalEligible: false,
      eventSourceModule: 'customers',
      sourceRecordId: mergeLogId,
      idempotencyKey: `m15:merge:${mergeLogId}`,
      eventSummary: 'Duplicate customer profile merged into surviving record',
      metadata: {
        mergeLogId,
        survivingCustomerId,
        mergedCustomerId,
      },
      occurredAt: mergedAt,
      actorUserId: mergedById,
    });
  }
}
