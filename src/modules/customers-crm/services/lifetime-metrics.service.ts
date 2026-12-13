import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_customerPackagePurchases_status,
  sms_m12RefundBackfillQuarantine_reviewStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';
import { acquireOrganizationCurrencyShareLock } from '../../../common/utils/org-currency-lock.util';
import { PrismaService } from '../../../database/prisma.service';
import { CustomerRoleContext } from '../../customers/utils/branch-scope.helper';
import { resolveCustomerId } from '../../customers/utils/customers-shared.helper';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';

export interface ReconcileMetricsResult {
  customerId: string;
  currencyCode: string;
  currencyDecimalPlaces: 0 | 2;
  hadMismatch: boolean;
  quarantineStatus: 'VERIFIED' | 'UNVERIFIED_QUARANTINED_REFUND';
  pendingQuarantineCount: number;
  reconciled: {
    grossSpendAmount: number;
    totalRefundedAmount: number;
    totalSpendAmount: number;
    settledFinancialTxCount: number;
    activePaidTxCount: number;
    averageTicketAmount: number;
  };
}

@Injectable()
export class LifetimeMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveOrgCurrencyDefaults(organizationId: string): Promise<{
    currencyCode: string;
    currencyDecimalPlaces: 0 | 2;
  }> {
    const settings = await this.prisma.sms_organizationSettings.findUnique({
      where: { organizationId },
      select: { currencyCode: true, currencyDecimalPlaces: true },
    });
    return {
      currencyCode: (settings?.currencyCode || 'INR').trim().toUpperCase(),
      currencyDecimalPlaces: settings?.currencyDecimalPlaces === 0 ? 0 : 2,
    };
  }

  private formatMetricSnapshot(
    row: {
      currencyCode: string;
      currencyDecimalPlaces: number;
      firstVisitDate: Date | null;
      lastVisitDate: Date | null;
      totalVisits: number;
      totalAppointmentsCompleted: number;
      totalAppointmentsCancelled: number;
      totalAppointmentsNoShow: number;
      grossSpendAmount: { toString(): string };
      totalRefundedAmount: { toString(): string };
      totalSpendAmount: { toString(): string };
      settledFinancialTxCount: number;
      activePaidTxCount: number;
      averageTicketAmount: { toString(): string };
      ltvScore: { toString(): string } | null;
      lastRecalculatedAt: Date;
    },
    includeLtvScore: boolean,
  ) {
    const decimals = row.currencyDecimalPlaces === 0 ? 0 : 2;
    const toNum = (v: { toString(): string }) =>
      CommonMoneyUtil.minorUnitsToNumber(
        CommonMoneyUtil.decimalToMinorUnits(v.toString(), decimals),
        decimals,
      );

    return {
      currencyCode: row.currencyCode,
      currencyDecimalPlaces: decimals,
      firstVisitDate: row.firstVisitDate,
      lastVisitDate: row.lastVisitDate,
      totalVisits: row.totalVisits,
      totalAppointmentsCompleted: row.totalAppointmentsCompleted,
      totalAppointmentsCancelled: row.totalAppointmentsCancelled,
      totalAppointmentsNoShow: row.totalAppointmentsNoShow,
      grossSpendAmount: toNum(row.grossSpendAmount),
      totalRefundedAmount: toNum(row.totalRefundedAmount),
      totalSpendAmount: toNum(row.totalSpendAmount),
      settledFinancialTxCount: row.settledFinancialTxCount,
      activePaidTxCount: row.activePaidTxCount,
      averageTicketAmount: toNum(row.averageTicketAmount),
      ...(includeLtvScore
        ? { ltvScore: row.ltvScore !== null ? Number(row.ltvScore.toString()) : null }
        : {}),
      lastRecalculatedAt: row.lastRecalculatedAt,
    };
  }

  async getStaffCustomerMetrics(ctx: CustomerRoleContext, customerId: string) {
    if (ctx.isInventoryManager) {
      throw new ForbiddenException({
        code: 'CUSTOMER_CRM_ACCESS_DENIED',
        message: 'Inventory Managers do not have access to customer CRM metrics.',
      });
    }
    if (
      ctx.isServiceStaff &&
      !ctx.isOwner &&
      !ctx.isSuperAdmin &&
      !ctx.isBranchManager &&
      !ctx.isFrontDesk
    ) {
      throw new ForbiddenException({
        code: 'CUSTOMER_CRM_FINANCIAL_METRICS_FORBIDDEN',
        message: 'Service Staff are not permitted to view customer financial lifetime metrics.',
      });
    }

    const resolved = await resolveCustomerId(this.prisma, ctx.organizationId, customerId, true);
    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        id: resolved.resolvedId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found in this organization.');
    }

    const [metric, pendingQuarantineCount, orgDefaults] = await Promise.all([
      this.prisma.sms_customerLifetimeMetrics.findUnique({
        where: {
          customerId_organizationId: {
            customerId: resolved.resolvedId,
            organizationId: ctx.organizationId,
          },
        },
      }),
      this.prisma.sms_m12RefundBackfillQuarantine.count({
        where: {
          organizationId: ctx.organizationId,
          reviewStatus: sms_m12RefundBackfillQuarantine_reviewStatus.pending_review,
          purchase: { customerId: resolved.resolvedId },
        },
      }),
      this.resolveOrgCurrencyDefaults(ctx.organizationId),
    ]);

    const base = metric
      ? this.formatMetricSnapshot(metric, true)
      : {
          currencyCode: orgDefaults.currencyCode,
          currencyDecimalPlaces: orgDefaults.currencyDecimalPlaces,
          firstVisitDate: null,
          lastVisitDate: null,
          totalVisits: 0,
          totalAppointmentsCompleted: 0,
          totalAppointmentsCancelled: 0,
          totalAppointmentsNoShow: 0,
          grossSpendAmount: 0,
          totalRefundedAmount: 0,
          totalSpendAmount: 0,
          settledFinancialTxCount: 0,
          activePaidTxCount: 0,
          averageTicketAmount: 0,
          ltvScore: null,
          lastRecalculatedAt: null,
        };

    return {
      customerId: resolved.resolvedId,
      wasRedirectedFromMergedId: resolved.wasRedirected,
      isVerified: pendingQuarantineCount === 0,
      quarantineStatus:
        pendingQuarantineCount > 0 ? 'UNVERIFIED_QUARANTINED_REFUND' : 'VERIFIED',
      pendingQuarantineCount,
      ...base,
    };
  }

  async getPortalMetricsSummary(organizationId: string, userId: string) {
    const customer = await this.prisma.sms_customers.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { id: true, deletedAt: true },
    });
    if (!customer || customer.deletedAt) {
      throw new NotFoundException('Linked customer portal profile not found.');
    }

    const [metric, orgDefaults, activePackagesCount, favoritesCount] = await Promise.all([
      this.prisma.sms_customerLifetimeMetrics.findUnique({
        where: {
          customerId_organizationId: {
            customerId: customer.id,
            organizationId,
          },
        },
      }),
      this.resolveOrgCurrencyDefaults(organizationId),
      this.prisma.sms_customerPackagePurchases.count({
        where: { organizationId, customerId: customer.id, status: 'active' },
      }),
      this.prisma.sms_customerFavorites.count({
        where: {
          organizationId,
          customerId: customer.id,
          dismissedAt: null,
          OR: [{ source: 'manual' }, { confirmedAt: { not: null } }],
        },
      }),
    ]);

    const snapshot = metric
      ? this.formatMetricSnapshot(metric, false)
      : {
          currencyCode: orgDefaults.currencyCode,
          currencyDecimalPlaces: orgDefaults.currencyDecimalPlaces,
          firstVisitDate: null,
          lastVisitDate: null,
          totalVisits: 0,
          totalAppointmentsCompleted: 0,
          totalAppointmentsCancelled: 0,
          totalAppointmentsNoShow: 0,
          grossSpendAmount: 0,
          totalRefundedAmount: 0,
          totalSpendAmount: 0,
          settledFinancialTxCount: 0,
          activePaidTxCount: 0,
          averageTicketAmount: 0,
          lastRecalculatedAt: null,
        };

    return {
      ...snapshot,
      activePackagesCount,
      favoritesCount,
    };
  }

  /**
   * Authoritative ledger rebuild for one active customer inside an active transaction.
   * Excludes invoice-linked M12 purchases (D16-05) so future M29/M31 ledgers never double-count.
   */
  async recalculateCustomerMetricsInTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId: string,
    actorUserId?: string | null,
    ipAddress?: string,
  ): Promise<ReconcileMetricsResult> {
    const orgCurrency = await acquireOrganizationCurrencyShareLock(tx, organizationId);
    const decimals = orgCurrency.currencyDecimalPlaces;

    // Ensure metric row exists before locking FOR UPDATE
    await tx.$executeRaw`
      INSERT INTO "sms_customerLifetimeMetrics" (
        "id", "organizationId", "customerId", "currencyCode", "currencyDecimalPlaces",
        "lastRecalculatedAt", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()}::uuid,
        ${organizationId}::uuid,
        ${customerId}::uuid,
        ${orgCurrency.currencyCode}::char(3),
        ${decimals}::smallint,
        NOW(),
        NOW(),
        NOW()
      )
      ON CONFLICT ("customerId", "organizationId") DO NOTHING
    `;

    const existingRows = await tx.$queryRaw<
      Array<{
        id: string;
        grossSpendAmount: Prisma.Decimal;
        totalRefundedAmount: Prisma.Decimal;
        totalSpendAmount: Prisma.Decimal;
        settledFinancialTxCount: number;
        activePaidTxCount: number;
        averageTicketAmount: Prisma.Decimal;
      }>
    >`
      SELECT "id", "grossSpendAmount", "totalRefundedAmount", "totalSpendAmount",
             "settledFinancialTxCount", "activePaidTxCount", "averageTicketAmount"
      FROM "sms_customerLifetimeMetrics"
      WHERE "customerId" = ${customerId}::uuid
        AND "organizationId" = ${organizationId}::uuid
      FOR UPDATE
    `;

    const existing = existingRows[0];

    const [standalonePurchases, pendingQuarantineCount] = await Promise.all([
      tx.sms_customerPackagePurchases.findMany({
        where: {
          organizationId,
          customerId,
          invoiceId: null,
        },
        select: {
          id: true,
          status: true,
          pricePaidAmount: true,
          approvedRefundAmount: true,
        },
      }),
      tx.sms_m12RefundBackfillQuarantine.count({
        where: {
          organizationId,
          reviewStatus: sms_m12RefundBackfillQuarantine_reviewStatus.pending_review,
          purchase: { customerId },
        },
      }),
    ]);

    let grossMinor = 0n;
    let refundedMinor = 0n;
    let settledTxCount = 0;
    let activePaidTxCount = 0;

    for (const p of standalonePurchases) {
      const paidMinor = CommonMoneyUtil.decimalToMinorUnits(p.pricePaidAmount, decimals);
      if (paidMinor <= 0n) {
        // Complimentary ($0.00) purchases do not inflate paid ticket counts or spend
        continue;
      }

      grossMinor += paidMinor;
      settledTxCount++;

      if (p.status === sms_customerPackagePurchases_status.cancelled) {
        if (p.approvedRefundAmount !== null) {
          const refMinor = CommonMoneyUtil.decimalToMinorUnits(
            p.approvedRefundAmount,
            decimals,
          );
          refundedMinor += refMinor;
          if (refMinor < paidMinor) {
            activePaidTxCount++;
          }
        } else {
          activePaidTxCount++;
        }
      } else {
        activePaidTxCount++;
      }
    }

    const netMinor = grossMinor > refundedMinor ? grossMinor - refundedMinor : 0n;
    const avgMinor = CommonMoneyUtil.computeRoundedAverageMinorUnits(
      netMinor,
      activePaidTxCount,
    );

    const prevGrossMinor = existing
      ? CommonMoneyUtil.decimalToMinorUnits(existing.grossSpendAmount, decimals)
      : 0n;
    const prevRefMinor = existing
      ? CommonMoneyUtil.decimalToMinorUnits(existing.totalRefundedAmount, decimals)
      : 0n;
    const prevNetMinor = existing
      ? CommonMoneyUtil.decimalToMinorUnits(existing.totalSpendAmount, decimals)
      : 0n;
    const prevAvgMinor = existing
      ? CommonMoneyUtil.decimalToMinorUnits(existing.averageTicketAmount, decimals)
      : 0n;

    const hadMismatch = Boolean(
      !existing ||
        prevGrossMinor !== grossMinor ||
        prevRefMinor !== refundedMinor ||
        prevNetMinor !== netMinor ||
        existing.settledFinancialTxCount !== settledTxCount ||
        existing.activePaidTxCount !== activePaidTxCount ||
        prevAvgMinor !== avgMinor,
    );

    await tx.sms_customerLifetimeMetrics.update({
      where: { id: existing.id },
      data: {
        currencyCode: orgCurrency.currencyCode,
        currencyDecimalPlaces: decimals,
        grossSpendAmount: new Prisma.Decimal(
          CommonMoneyUtil.minorUnitsToDecimalString(grossMinor, decimals),
        ),
        totalRefundedAmount: new Prisma.Decimal(
          CommonMoneyUtil.minorUnitsToDecimalString(refundedMinor, decimals),
        ),
        totalSpendAmount: new Prisma.Decimal(
          CommonMoneyUtil.minorUnitsToDecimalString(netMinor, decimals),
        ),
        settledFinancialTxCount: settledTxCount,
        activePaidTxCount,
        averageTicketAmount: new Prisma.Decimal(
          CommonMoneyUtil.minorUnitsToDecimalString(avgMinor, decimals),
        ),
        lastRecalculatedAt: new Date(),
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      tx,
      organizationId,
      actorUserId ?? undefined,
      'CUSTOMER_LIFETIME_METRICS_RECONCILED',
      existing
        ? {
            grossSpendAmount: existing.grossSpendAmount.toString(),
            totalRefundedAmount: existing.totalRefundedAmount.toString(),
            totalSpendAmount: existing.totalSpendAmount.toString(),
            settledFinancialTxCount: existing.settledFinancialTxCount,
            activePaidTxCount: existing.activePaidTxCount,
          }
        : null,
      {
        customerId,
        hadMismatch,
        quarantineStatus:
          pendingQuarantineCount > 0 ? 'UNVERIFIED_QUARANTINED_REFUND' : 'VERIFIED',
        grossSpendAmount: CommonMoneyUtil.minorUnitsToNumber(grossMinor, decimals),
        totalRefundedAmount: CommonMoneyUtil.minorUnitsToNumber(refundedMinor, decimals),
        totalSpendAmount: CommonMoneyUtil.minorUnitsToNumber(netMinor, decimals),
        settledFinancialTxCount: settledTxCount,
        activePaidTxCount,
        averageTicketAmount: CommonMoneyUtil.minorUnitsToNumber(avgMinor, decimals),
      },
      ipAddress,
    );

    return {
      customerId,
      currencyCode: orgCurrency.currencyCode,
      currencyDecimalPlaces: decimals,
      hadMismatch,
      quarantineStatus:
        pendingQuarantineCount > 0 ? 'UNVERIFIED_QUARANTINED_REFUND' : 'VERIFIED',
      pendingQuarantineCount,
      reconciled: {
        grossSpendAmount: CommonMoneyUtil.minorUnitsToNumber(grossMinor, decimals),
        totalRefundedAmount: CommonMoneyUtil.minorUnitsToNumber(refundedMinor, decimals),
        totalSpendAmount: CommonMoneyUtil.minorUnitsToNumber(netMinor, decimals),
        settledFinancialTxCount: settledTxCount,
        activePaidTxCount,
        averageTicketAmount: CommonMoneyUtil.minorUnitsToNumber(avgMinor, decimals),
      },
    };
  }

  async recalculateCustomerMetrics(
    ctx: CustomerRoleContext,
    customerId: string,
    ipAddress?: string,
  ): Promise<ReconcileMetricsResult> {
    const resolved = await resolveCustomerId(this.prisma, ctx.organizationId, customerId, true);
    const customer = await this.prisma.sms_customers.findFirst({
      where: { id: resolved.resolvedId, organizationId: ctx.organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found in this organization.');
    }

    return this.prisma.$transaction((tx) =>
      this.recalculateCustomerMetricsInTx(
        tx,
        ctx.organizationId,
        customer.id,
        ctx.userId,
        ipAddress,
      ),
    );
  }

  async reconcileOrganizationMetrics(
    organizationId: string,
    actorUserId?: string | null,
    ipAddress?: string,
  ) {
    // Cleanup any stray metrics on soft-deleted or merged-away customers first
    const cleaned = await this.prisma.sms_customerLifetimeMetrics.deleteMany({
      where: {
        organizationId,
        customer: {
          OR: [{ deletedAt: { not: null } }, { mergesAsMerged: { isNot: null } }],
        },
      },
    });

    const activeCustomers = await this.prisma.sms_customers.findMany({
      where: {
        organizationId,
        deletedAt: null,
        mergesAsMerged: null,
      },
      select: { id: true },
    });

    const results: ReconcileMetricsResult[] = [];
    for (const c of activeCustomers) {
      const res = await this.prisma.$transaction((tx) =>
        this.recalculateCustomerMetricsInTx(tx, organizationId, c.id, actorUserId, ipAddress),
      );
      results.push(res);
    }

    return {
      organizationId,
      processedCustomers: results.length,
      mismatchesCorrected: results.filter((r) => r.hadMismatch).length,
      quarantinedCustomers: results.filter((r) => r.pendingQuarantineCount > 0).length,
      removedOrphanMetricsCount: cleaned.count,
      results,
    };
  }
}
