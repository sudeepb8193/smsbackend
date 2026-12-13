import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_customerPackagePurchases_status,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
  sms_m12RefundBackfillQuarantine_reviewStatus,
} from '@prisma/client';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';
import { acquireOrganizationCurrencyShareLock } from '../../../common/utils/org-currency-lock.util';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { PrismaService } from '../../../database/prisma.service';
import { CustomerRoleContext } from '../../customers/utils/branch-scope.helper';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import { QueryQuarantineDto, ResolveQuarantineDto } from '../dto/timeline.dto';
import { CustomerCrmIngestionService } from './customer-crm-ingestion.service';
import { LifetimeMetricsService } from './lifetime-metrics.service';

@Injectable()
export class M12QuarantineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ingestionService: CustomerCrmIngestionService,
    private readonly lifetimeMetricsService: LifetimeMetricsService,
  ) {}

  async listQuarantinedRefunds(ctx: CustomerRoleContext, query: QueryQuarantineDto) {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);
    const where: Prisma.sms_m12RefundBackfillQuarantineWhereInput = {
      organizationId: ctx.organizationId,
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.sms_m12RefundBackfillQuarantine.count({ where }),
      this.prisma.sms_m12RefundBackfillQuarantine.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ reviewStatus: 'asc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          purchaseId: true,
          sourceAuditLogIds: true,
          detectedIssue: true,
          rawRefundValue: true,
          proposedResolution: true,
          reviewStatus: true,
          resolvedAt: true,
          resolutionNote: true,
          createdAt: true,
          resolvedBy: { select: { id: true, displayName: true } },
          purchase: {
            select: {
              id: true,
              customerId: true,
              branchId: true,
              packageNameSnapshot: true,
              pricePaidAmount: true,
              approvedRefundAmount: true,
              refundCurrencyCode: true,
              cancelledAt: true,
              customer: {
                select: {
                  id: true,
                  customerCode: true,
                  fullName: true,
                },
              },
            },
          },
        },
      }),
    ]);

    return createPaginatedResponse(items, total, page, limit);
  }

  async resolveQuarantinedRefund(
    ctx: CustomerRoleContext,
    quarantineId: string,
    dto: ResolveQuarantineDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // TC-22 Rank #1 Currency Lock
      const orgCurrency = await acquireOrganizationCurrencyShareLock(tx, ctx.organizationId);

      const qRows = await tx.$queryRaw<
        Array<{
          id: string;
          purchaseId: string;
          reviewStatus: sms_m12RefundBackfillQuarantine_reviewStatus;
        }>
      >`
        SELECT "id", "purchaseId", "reviewStatus"
        FROM "sms_m12RefundBackfillQuarantine"
        WHERE "id" = ${quarantineId}::uuid
          AND "organizationId" = ${ctx.organizationId}::uuid
        FOR UPDATE
      `;

      if (qRows.length === 0) {
        throw new NotFoundException({
          code: 'QUARANTINE_RECORD_NOT_FOUND',
          message: 'Refund quarantine record not found in your organization.',
        });
      }

      const quarantine = qRows[0];
      if (quarantine.reviewStatus !== sms_m12RefundBackfillQuarantine_reviewStatus.pending_review) {
        throw new ConflictException({
          code: 'QUARANTINE_ALREADY_RESOLVED',
          message: 'This refund quarantine entry has already been resolved.',
        });
      }

      const purchase = await tx.sms_customerPackagePurchases.findFirst({
        where: {
          id: quarantine.purchaseId,
          organizationId: ctx.organizationId,
        },
        select: {
          id: true,
          customerId: true,
          branchId: true,
          invoiceId: true,
          packageNameSnapshot: true,
          status: true,
          pricePaidAmount: true,
          approvedRefundAmount: true,
          cancelledAt: true,
        },
      });

      if (!purchase || purchase.status !== sms_customerPackagePurchases_status.cancelled) {
        throw new ConflictException({
          code: 'INVALID_QUARANTINE_PURCHASE_STATE',
          message: 'Linked package purchase is missing or no longer in cancelled state.',
        });
      }

      const paidMinor = CommonMoneyUtil.decimalToMinorUnits(
        purchase.pricePaidAmount,
        orgCurrency.currencyDecimalPlaces,
      );
      const refundMinor = CommonMoneyUtil.decimalToMinorUnits(
        dto.approvedRefundAmount,
        orgCurrency.currencyDecimalPlaces,
      );

      if (refundMinor < 0n || refundMinor > paidMinor) {
        throw new BadRequestException({
          code: 'INVALID_APPROVED_REFUND_AMOUNT',
          message: `Approved refund must be between 0 and ${purchase.pricePaidAmount.toString()}.`,
        });
      }

      const refundStr = CommonMoneyUtil.minorUnitsToDecimalString(
        refundMinor,
        orgCurrency.currencyDecimalPlaces,
      );
      const now = new Date();

      await tx.sms_customerPackagePurchases.update({
        where: { id: purchase.id },
        data: {
          approvedRefundAmount: new Prisma.Decimal(refundStr),
          refundCurrencyCode: orgCurrency.currencyCode,
        },
      });

      await tx.sms_m12RefundBackfillQuarantine.update({
        where: { id: quarantine.id },
        data: {
          reviewStatus: sms_m12RefundBackfillQuarantine_reviewStatus.resolved,
          resolvedById: ctx.userId,
          resolvedAt: now,
          resolutionNote: dto.resolutionNote.trim(),
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'M12_QUARANTINE_REFUND_RESOLVED',
        { purchaseId: purchase.id, previousApprovedRefundAmount: purchase.approvedRefundAmount },
        {
          quarantineId: quarantine.id,
          purchaseId: purchase.id,
          approvedRefundAmount: Number(refundStr),
          refundCurrencyCode: orgCurrency.currencyCode,
          resolutionNote: dto.resolutionNote.trim(),
        },
        ipAddress,
      );

      if (refundMinor > 0n) {
        const isFullRefund = paidMinor > 0n && refundMinor === paidMinor;
        await this.ingestionService.recordEventInTx(tx, {
          organizationId: ctx.organizationId,
          customerId: purchase.customerId,
          branchId: purchase.branchId,
          eventType: sms_customerTimelineEvents_eventType.refund_issued,
          eventCategory: sms_customerTimelineEvents_category.payments,
          sensitivityTier: sms_customerTimelineEvents_sensitivityTier.financial,
          isPortalEligible: true,
          eventSourceModule: 'service_packages',
          sourceRecordId: purchase.id,
          idempotencyKey: `m12:pkg_cancel_refund:${purchase.id}`,
          eventSummary: `Package refund resolved for "${purchase.packageNameSnapshot}"`,
          eventAmount: refundStr,
          currencyCode: orgCurrency.currencyCode,
          currencyDecimalPlaces: orgCurrency.currencyDecimalPlaces,
          metadata: {
            packagePurchaseId: purchase.id,
            packageName: purchase.packageNameSnapshot,
            isFullRefund,
            resolvedFromQuarantineId: quarantine.id,
          },
          occurredAt: purchase.cancelledAt ?? now,
          actorUserId: ctx.userId,
        });
      }

      const reconciledMetrics = await this.lifetimeMetricsService.recalculateCustomerMetricsInTx(
        tx,
        ctx.organizationId,
        purchase.customerId,
        ctx.userId,
        ipAddress,
      );

      return {
        quarantineId: quarantine.id,
        purchaseId: purchase.id,
        approvedRefundAmount: Number(refundStr),
        refundCurrencyCode: orgCurrency.currencyCode,
        reviewStatus: sms_m12RefundBackfillQuarantine_reviewStatus.resolved,
        resolvedAt: now,
        reconciledMetrics,
      };
    });
  }
}
