import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import {
  addCalendarDays,
  daysUntilExpiry,
  formatDateOnly,
  getOrgTodayDate,
  resolveOrganizationTimezone,
} from '../utils/package-date.util';
import { decimalToAmount } from '../utils/package-pricing.util';
import { PackageAuditService } from './package-audit.service';
import { PackageBranchAvailabilityService } from './package-branch-availability.service';
import { QueryExpiringPurchasesDto } from '../dto/customer-portal.dto';

@Injectable()
export class PackageExpiryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: PackageAuditService,
    private readonly branchAvailabilityService: PackageBranchAvailabilityService,
  ) {}

  /**
   * Idempotently marks overdue active purchases as expired using a per-organization advisory lock.
   */
  async reconcileExpiredPurchases(organizationId: string, performedById?: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockKey = `pkg_expiry:${organizationId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      const timezone = await resolveOrganizationTimezone(tx, organizationId);
      const orgToday = getOrgTodayDate(timezone);

      const expiredRows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "sms_customerPackagePurchases"
        SET "status" = 'expired',
            "updatedAt" = NOW()
        WHERE "organizationId" = ${organizationId}::uuid
          AND "status" = 'active'
          AND "expiryDate" < ${orgToday}::date
        RETURNING "id"
      `;

      if (expiredRows.length > 0) {
        await this.auditService.record(
          {
            organizationId,
            performedById: performedById ?? null,
            action: 'PACKAGE_PURCHASES_BATCH_EXPIRED',
            newValue: {
              expiredCount: expiredRows.length,
              purchaseIds: expiredRows.map((r) => r.id),
              evaluatedDate: formatDateOnly(orgToday),
              timezone,
            },
          },
          tx,
        );
      }

      return {
        organizationId,
        timezone,
        evaluatedDate: formatDateOnly(orgToday),
        expiredCount: expiredRows.length,
        expiredPurchaseIds: expiredRows.map((r) => r.id),
      };
    });
  }

  /**
   * Lists active purchases expiring within the specified calendar-day window (e.g., 7, 14, 30 days).
   */
  async getExpiringPurchasesReport(
    organizationId: string,
    query: QueryExpiringPurchasesDto,
    user: AuthenticatedUser,
  ) {
    await this.reconcileExpiredPurchases(organizationId);

    const scope = await this.branchAvailabilityService.getBranchScopeContext(
      user,
      'service_packages.purchase_history',
    );

    const timezone = await resolveOrganizationTimezone(this.prisma, organizationId);
    const orgToday = getOrgTodayDate(timezone);
    const windowDays = query.days ?? 7;
    const windowEnd = addCalendarDays(orgToday, windowDays);

    if (query.branchId && !scope.isAllBranches && !scope.allowedBranchIds.includes(query.branchId)) {
      return createPaginatedResponse([], 0, query.page ?? 1, query.limit ?? 10);
    }

    const branchFilter = query.branchId
      ? query.branchId
      : !scope.isAllBranches
        ? { in: scope.allowedBranchIds }
        : undefined;

    const where = {
      organizationId,
      status: 'active' as const,
      expiryDate: {
        gte: orgToday,
        lte: windowEnd,
      },
      ...(branchFilter ? { branchId: branchFilter } : {}),
    };

    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    const [total, rows] = await Promise.all([
      this.prisma.sms_customerPackagePurchases.count({ where }),
      this.prisma.sms_customerPackagePurchases.findMany({
        where,
        orderBy: [{ expiryDate: 'asc' }, { createdAt: 'asc' }],
        skip,
        take: limit,
        select: {
          id: true,
          packageId: true,
          packageNameSnapshot: true,
          usageLimitType: true,
          purchaseDate: true,
          expiryDate: true,
          pricePaidAmount: true,
          customer: {
            select: {
              id: true,
              fullName: true,
              phoneCountryCode: true,
              phoneNumber: true,
              email: true,
            },
          },
          branch: {
            select: { id: true, name: true, code: true },
          },
          purchaseItems: {
            select: {
              serviceId: true,
              serviceNameSnapshot: true,
              quantityIncluded: true,
            },
          },
        },
      }),
    ]);

    const purchaseIds = rows.map((r) => r.id);
    const usageTotals =
      purchaseIds.length > 0
        ? await this.prisma.sms_customerPackageUsageLogs.groupBy({
            by: ['packagePurchaseId', 'serviceId'],
            where: {
              organizationId,
              packagePurchaseId: { in: purchaseIds },
              isReversed: false,
            },
            _sum: { quantityUsed: true },
          })
        : [];

    const usageMap = new Map<string, number>();
    for (const u of usageTotals) {
      usageMap.set(`${u.packagePurchaseId}:${u.serviceId}`, u._sum.quantityUsed ?? 0);
    }

    const items = rows.map((r) => ({
      id: r.id,
      packageId: r.packageId,
      packageName: r.packageNameSnapshot,
      usageLimitType: r.usageLimitType,
      purchaseDate: formatDateOnly(r.purchaseDate),
      expiryDate: formatDateOnly(r.expiryDate),
      daysRemaining: daysUntilExpiry(r.expiryDate, orgToday),
      pricePaidAmount: decimalToAmount(r.pricePaidAmount),
      customer: r.customer,
      branch: r.branch,
      remainingItems: r.purchaseItems.map((item) => {
        const used = usageMap.get(`${r.id}:${item.serviceId}`) ?? 0;
        return {
          serviceId: item.serviceId,
          serviceName: item.serviceNameSnapshot,
          quantityIncluded: item.quantityIncluded,
          quantityUsed: used,
          quantityRemaining:
            item.quantityIncluded !== null ? Math.max(0, item.quantityIncluded - used) : null,
        };
      }),
    }));

    return {
      ...createPaginatedResponse(items, total, page, limit),
      meta: {
        timezone,
        evaluatedDate: formatDateOnly(orgToday),
        windowDays,
        windowEndDate: formatDateOnly(windowEnd),
      },
    };
  }
}
