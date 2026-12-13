import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_branches_status,
  sms_customerPackagePurchases_status,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
  sms_servicePackages_usageLimitType,
  sms_servicePackages_validityType,
} from '@prisma/client';
import {
  CUSTOMER_CRM_INGESTION_SERVICE,
  type ICustomerCrmIngestionService,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';
import { acquireOrganizationCurrencyShareLock } from '../../../common/utils/org-currency-lock.util';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { ServicesService } from '../../services/services/services.service';
import {
  CancelPurchaseDto,
  QueryPurchasesDto,
  SellPackageDto,
} from '../dto/purchase-redemption.dto';
import {
  computePurchaseExpiryDate,
  daysUntilExpiry,
  formatDateOnly,
  getOrgTodayDate,
  parseDateOnly,
  resolveOrganizationTimezone,
} from '../utils/package-date.util';
import {
  computePurchaseSettlement,
  decimalToAmount,
  decimalToPaise,
  paiseToAmount,
  paiseToDecimalString,
} from '../utils/package-pricing.util';
import { PackageAuditService } from './package-audit.service';
import { PackageBranchAvailabilityService } from './package-branch-availability.service';
import { PackageExpiryService } from './package-expiry.service';

@Injectable()
export class PackagePurchaseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly servicesService: ServicesService,
    private readonly auditService: PackageAuditService,
    private readonly branchAvailabilityService: PackageBranchAvailabilityService,
    private readonly expiryService: PackageExpiryService,
    @Optional()
    @Inject(CUSTOMER_CRM_INGESTION_SERVICE)
    private readonly crmIngestion?: ICustomerCrmIngestionService,
  ) {}

  /**
   * Resolves and validates branch authorization for package sale.
   */
  private async resolveSaleBranchId(
    organizationId: string,
    user: AuthenticatedUser,
    requestedBranchId?: string,
  ): Promise<string> {
    const scope = await this.branchAvailabilityService.getBranchScopeContext(
      user,
      'service_packages.sell',
    );

    let targetBranchId = requestedBranchId;
    if (!targetBranchId) {
      if (scope.allowedBranchIds.length === 1) {
        targetBranchId = scope.allowedBranchIds[0];
      } else {
        throw new BadRequestException({
          code: 'BRANCH_ID_REQUIRED',
          message: 'branchId is required when recording a package sale',
        });
      }
    }

    if (!scope.isAllBranches && !scope.allowedBranchIds.includes(targetBranchId)) {
      throw new ForbiddenException({
        code: 'BRANCH_SCOPE_DENIED',
        message: 'You are not authorized to sell packages at this branch',
      });
    }

    const branch = await this.prisma.sms_branches.findFirst({
      where: {
        id: targetBranchId,
        organizationId,
        deletedAt: null,
        status: sms_branches_status.active,
      },
      select: { id: true },
    });

    if (!branch) {
      throw new NotFoundException('Active selling branch not found in your organization');
    }

    return branch.id;
  }

  /**
   * Executes an idempotent package purchase with full immutable snapshot creation.
   * Exported for both Module 12 API and future Module 28 POS checkout transactions.
   */
  async createPurchaseAfterPayment(
    organizationId: string,
    packageId: string,
    dto: SellPackageDto,
    user: AuthenticatedUser,
    externalTx?: Prisma.TransactionClient,
    ipAddress?: string,
  ) {
    const branchId = await this.resolveSaleBranchId(organizationId, user, dto.branchId);
    const idempotencyKey = dto.idempotencyKey.trim();

    const runInTx = async (tx: Prisma.TransactionClient) => {
      // 0. TC-22 Rank #1 Currency Share Lock (guarantees consistent org currency/decimals)
      const orgCurrency = await acquireOrganizationCurrencyShareLock(tx, organizationId);

      // 1. Idempotency check
      const existingByKey = await tx.sms_customerPackagePurchases.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId,
            idempotencyKey,
          },
        },
        select: {
          id: true,
          packageId: true,
          customerId: true,
          branchId: true,
        },
      });

      if (existingByKey) {
        if (
          existingByKey.packageId !== packageId ||
          existingByKey.customerId !== dto.customerId ||
          existingByKey.branchId !== branchId
        ) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            message:
              'Idempotency key was already used for a different package, customer, or branch purchase',
          });
        }
        return { purchaseId: existingByKey.id, idempotentReplay: true };
      }

      // 2. Lock and verify package
      const lockedPkg = await tx.$queryRaw<
        Array<{
          id: string;
          name: string;
          slug: string;
          packagePriceAmount: Prisma.Decimal;
          validityType: sms_servicePackages_validityType;
          validityDays: number;
          fixedExpiryDate: Date | null;
          usageLimitType: sms_servicePackages_usageLimitType;
          status: sms_activeInactive;
        }>
      >`
        SELECT "id", "name", "slug", "packagePriceAmount", "validityType", "validityDays", "fixedExpiryDate",
               "usageLimitType", "status"
        FROM "sms_servicePackages"
        WHERE "id" = ${packageId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR SHARE
      `;

      if (lockedPkg.length === 0) {
        throw new NotFoundException('Service package not found');
      }
      const pkg = lockedPkg[0];

      if (pkg.status !== sms_activeInactive.active) {
        throw new BadRequestException({
          code: 'PACKAGE_INACTIVE',
          message: `Package "${pkg.name}" is inactive and cannot be sold`,
        });
      }

      // 3. Verify branch sellability (0 explicit rules = available everywhere)
      const [allRulesCount, branchRule] = await Promise.all([
        tx.sms_servicePackageBranchAvailability.count({ where: { packageId } }),
        tx.sms_servicePackageBranchAvailability.findUnique({
          where: { packageId_branchId: { packageId, branchId } },
          select: { isAvailable: true },
        }),
      ]);

      const isSellableAtBranch =
        allRulesCount === 0 ? true : Boolean(branchRule?.isAvailable);

      if (!isSellableAtBranch) {
        throw new BadRequestException({
          code: 'PACKAGE_NOT_AVAILABLE_AT_BRANCH',
          message: `Package "${pkg.name}" is not available for sale at the selected branch`,
        });
      }

      // 4. Verify customer belongs to org and is active/unmerged/unblocked
      const customer = await tx.sms_customers.findFirst({
        where: {
          id: dto.customerId,
          organizationId,
          deletedAt: null,
        },
        select: {
          id: true,
          fullName: true,
          status: true,
          mergesAsMerged: { select: { id: true } },
        },
      });

      if (!customer) {
        throw new NotFoundException('Customer not found in your organization');
      }
      if (customer.mergesAsMerged) {
        throw new BadRequestException({
          code: 'CUSTOMER_MERGED',
          message: 'Cannot sell a package to a merged customer profile; select the primary customer profile',
        });
      }
      if (customer.status === 'blocked') {
        throw new ForbiddenException({
          code: 'CUSTOMER_BLOCKED',
          message: 'Cannot sell a service package to a blocked customer profile',
        });
      }

      // 5. Fetch current package composition
      const compositionItems = await tx.sms_servicePackageItems.findMany({
        where: { packageId },
        orderBy: { createdAt: 'asc' },
        select: {
          serviceId: true,
          quantityIncluded: true,
          service: {
            select: {
              id: true,
              name: true,
              slug: true,
              basePriceAmount: true,
              baseDurationMinutes: true,
              status: true,
              deletedAt: true,
              category: { select: { name: true } },
            },
          },
        },
      });

      if (compositionItems.length === 0) {
        throw new BadRequestException({
          code: 'PACKAGE_COMPOSITION_EMPTY',
          message: 'Cannot sell a package without included services',
        });
      }

      // 6. Resolve dates in organization timezone
      const timezone = await resolveOrganizationTimezone(tx, organizationId);
      const purchaseDateOnly = dto.purchaseDate
        ? parseDateOnly(dto.purchaseDate, 'purchaseDate')
        : getOrgTodayDate(timezone);

      const expiryDateOnly = computePurchaseExpiryDate(
        pkg.validityType,
        pkg.validityDays,
        pkg.fixedExpiryDate,
        purchaseDateOnly,
      );

      // 7. Determine frozen catalog price & paid amount in organization currency minor units
      const catalogPriceDecimal = pkg.packagePriceAmount;
      const paidMinor =
        dto.pricePaidAmount !== undefined
          ? CommonMoneyUtil.decimalToMinorUnits(
              dto.pricePaidAmount,
              orgCurrency.currencyDecimalPlaces,
            )
          : CommonMoneyUtil.decimalToMinorUnits(
              catalogPriceDecimal,
              orgCurrency.currencyDecimalPlaces,
            );
      const paidDecimal = new Prisma.Decimal(
        CommonMoneyUtil.minorUnitsToDecimalString(paidMinor, orgCurrency.currencyDecimalPlaces),
      );

      // 8. Resolve effective branch service price snapshot for each service via Module 11 contract
      const resolvedItems = await Promise.all(
        compositionItems.map(async (item) => {
          if (item.service.deletedAt || item.service.status === 'discontinued') {
            throw new BadRequestException({
              code: 'PACKAGE_CONTAINS_DISCONTINUED_SERVICE',
              message: `Service "${item.service.name}" in this package is discontinued; update package composition first`,
            });
          }

          let snapshotPricePaise = decimalToPaise(item.service.basePriceAmount);
          let snapshotDuration = item.service.baseDurationMinutes;
          try {
            const effective = await this.servicesService.resolveEffectivePrice(
              item.serviceId,
              branchId,
              purchaseDateOnly,
            );
            snapshotPricePaise = decimalToPaise(effective.priceAmount);
            snapshotDuration = effective.durationMinutes;
          } catch {
            // Fallback to basePriceAmount if effective resolver fails
          }

          return {
            serviceId: item.serviceId,
            serviceNameSnapshot: item.service.name,
            serviceSlugSnapshot: item.service.slug,
            serviceCategoryNameSnapshot: item.service.category?.name ?? null,
            serviceDurationSnapshot: snapshotDuration,
            quantityIncluded:
              pkg.usageLimitType === sms_servicePackages_usageLimitType.unlimited_within_validity
                ? null
                : item.quantityIncluded,
            servicePriceSnapshot: new Prisma.Decimal(paiseToDecimalString(snapshotPricePaise)),
          };
        }),
      );

      // 9. Insert immutable purchase + purchase item snapshots
      let purchaseId: string;
      try {
        const created = await tx.sms_customerPackagePurchases.create({
          data: {
            organizationId,
            packageId: pkg.id,
            customerId: customer.id,
            branchId,
            invoiceId: dto.invoiceId ?? null,
            packageNameSnapshot: pkg.name,
            packageSlugSnapshot: pkg.slug,
            catalogPriceSnapshot: catalogPriceDecimal,
            pricePaidAmount: paidDecimal,
            usageLimitType: pkg.usageLimitType,
            validityTypeSnapshot: pkg.validityType,
            validityDaysSnapshot:
              pkg.validityType === sms_servicePackages_validityType.days_from_purchase
                ? pkg.validityDays
                : null,
            purchaseDate: purchaseDateOnly,
            expiryDate: expiryDateOnly,
            status: sms_customerPackagePurchases_status.active,
            idempotencyKey,
            recordedById: user.id,
          },
          select: { id: true },
        });
        purchaseId = created.id;

        await tx.sms_customerPackagePurchaseItems.createMany({
          data: resolvedItems.map((ri) => ({
            organizationId,
            packagePurchaseId: purchaseId,
            serviceId: ri.serviceId,
            serviceNameSnapshot: ri.serviceNameSnapshot,
            serviceSlugSnapshot: ri.serviceSlugSnapshot,
            serviceCategoryNameSnapshot: ri.serviceCategoryNameSnapshot,
            serviceDurationSnapshot: ri.serviceDurationSnapshot,
            quantityIncluded: ri.quantityIncluded,
            servicePriceSnapshot: ri.servicePriceSnapshot,
          })),
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          const raced = await this.prisma.sms_customerPackagePurchases.findUnique({
            where: {
              organizationId_idempotencyKey: { organizationId, idempotencyKey },
            },
            select: { id: true, packageId: true, customerId: true, branchId: true },
          });
          if (raced) {
            if (
              raced.packageId !== packageId ||
              raced.customerId !== dto.customerId ||
              raced.branchId !== branchId
            ) {
              throw new ConflictException({
                code: 'IDEMPOTENCY_KEY_CONFLICT',
                message: 'Idempotency key conflict across different purchase attributes',
              });
            }
            return { purchaseId: raced.id, idempotentReplay: true };
          }
        }
        throw err;
      }

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: purchaseId,
          action: 'PACKAGE_PURCHASED',
          newValue: {
            packagePurchaseId: purchaseId,
            packageId: pkg.id,
            customerId: customer.id,
            branchId,
            packageNameSnapshot: pkg.name,
            catalogPriceSnapshot: catalogPriceDecimal.toString(),
            pricePaidAmount: paidDecimal.toString(),
            currencyCode: orgCurrency.currencyCode,
            currencyDecimalPlaces: orgCurrency.currencyDecimalPlaces,
            usageLimitType: pkg.usageLimitType,
            purchaseDate: formatDateOnly(purchaseDateOnly),
            expiryDate: formatDateOnly(expiryDateOnly),
            itemsSnapshotCount: resolvedItems.length,
            isComplimentary: paidMinor === 0n,
          },
          ipAddress,
        },
        tx,
      );

      await this.crmIngestion?.recordEventInTx(tx, {
        organizationId,
        customerId: customer.id,
        branchId,
        eventType: sms_customerTimelineEvents_eventType.package_purchased,
        eventCategory: sms_customerTimelineEvents_category.packages,
        sensitivityTier: sms_customerTimelineEvents_sensitivityTier.financial,
        isPortalEligible: true,
        eventSourceModule: 'service_packages',
        sourceRecordId: purchaseId,
        idempotencyKey: `m12:pkg_purchase:${purchaseId}`,
        eventSummary:
          paidMinor === 0n
            ? `Received complimentary package "${pkg.name}"`
            : `Purchased package "${pkg.name}"`,
        eventAmount: paidDecimal,
        currencyCode: orgCurrency.currencyCode,
        currencyDecimalPlaces: orgCurrency.currencyDecimalPlaces,
        metadata: {
          packagePurchaseId: purchaseId,
          packageId: pkg.id,
          packageName: pkg.name,
          isComplimentary: paidMinor === 0n,
          invoiceId: dto.invoiceId ?? null,
        },
        occurredAt: new Date(),
        actorUserId: user.id,
        ...(dto.invoiceId == null && paidMinor > 0n
          ? {
              metricsDelta: {
                currencyCode: orgCurrency.currencyCode,
                currencyDecimalPlaces: orgCurrency.currencyDecimalPlaces,
                grossSpendDeltaMinor: paidMinor,
                netSpendDeltaMinor: paidMinor,
                settledTxCountDelta: 1,
                activePaidTxCountDelta: 1,
              },
            }
          : {}),
      });

      return { purchaseId, idempotentReplay: false };
    };

    const { purchaseId, idempotentReplay } = externalTx
      ? await runInTx(externalTx)
      : await this.prisma.$transaction(runInTx, { maxWait: 5000, timeout: 10000 });

    const detail = await this.getPurchaseDetail(organizationId, purchaseId, user);
    return {
      ...detail,
      idempotentReplay,
    };
  }

  /**
   * Lists customer package purchases with branch scoping, remaining balance summary, and expiry sync.
   */
  async listPurchases(
    organizationId: string,
    query: QueryPurchasesDto,
    user: AuthenticatedUser,
  ) {
    await this.expiryService.reconcileExpiredPurchases(organizationId);

    const scope = await this.branchAvailabilityService.getBranchScopeContext(
      user,
      'service_packages.purchase_history',
    );

    if (query.branchId && !scope.isAllBranches && !scope.allowedBranchIds.includes(query.branchId)) {
      throw new ForbiddenException({
        code: 'BRANCH_SCOPE_DENIED',
        message: 'You do not have access to view purchases from that branch',
      });
    }

    const timezone = await resolveOrganizationTimezone(this.prisma, organizationId);
    const orgToday = getOrgTodayDate(timezone);

    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    const branchWhere = query.branchId
      ? query.branchId
      : !scope.isAllBranches
        ? { in: scope.allowedBranchIds }
        : undefined;

    const where: Prisma.sms_customerPackagePurchasesWhereInput = {
      organizationId,
      ...(branchWhere ? { branchId: branchWhere } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.packageId ? { packageId: query.packageId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { packageNameSnapshot: { contains: query.search.trim(), mode: 'insensitive' } },
              {
                customer: {
                  fullName: { contains: query.search.trim(), mode: 'insensitive' },
                },
              },
              {
                customer: {
                  phoneNumber: { contains: query.search.trim(), mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.sms_customerPackagePurchases.count({ where }),
      this.prisma.sms_customerPackagePurchases.findMany({
        where,
        orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
        select: {
          id: true,
          packageId: true,
          customerId: true,
          branchId: true,
          invoiceId: true,
          packageNameSnapshot: true,
          packageSlugSnapshot: true,
          catalogPriceSnapshot: true,
          pricePaidAmount: true,
          usageLimitType: true,
          validityTypeSnapshot: true,
          validityDaysSnapshot: true,
          purchaseDate: true,
          expiryDate: true,
          status: true,
          cancelledAt: true,
          cancellationReason: true,
          createdAt: true,
          customer: {
            select: {
              id: true,
              fullName: true,
              phoneCountryCode: true,
              phoneNumber: true,
              email: true,
            },
          },
          branch: { select: { id: true, name: true, code: true } },
          purchaseItems: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              serviceId: true,
              serviceNameSnapshot: true,
              quantityIncluded: true,
              servicePriceSnapshot: true,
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

    const mapped = rows.map((r) => {
      const itemsSummary = r.purchaseItems.map((item) => {
        const used = usageMap.get(`${r.id}:${item.serviceId}`) ?? 0;
        return {
          purchaseItemId: item.id,
          serviceId: item.serviceId,
          serviceName: item.serviceNameSnapshot,
          quantityIncluded: item.quantityIncluded,
          quantityUsed: used,
          quantityRemaining:
            item.quantityIncluded !== null ? Math.max(0, item.quantityIncluded - used) : null,
          servicePriceSnapshot: decimalToAmount(item.servicePriceSnapshot),
        };
      });

      const daysLeft = daysUntilExpiry(r.expiryDate, orgToday);

      return {
        id: r.id,
        packageId: r.packageId,
        packageName: r.packageNameSnapshot,
        packageSlug: r.packageSlugSnapshot,
        catalogPriceSnapshot: decimalToAmount(r.catalogPriceSnapshot),
        pricePaidAmount: decimalToAmount(r.pricePaidAmount),
        usageLimitType: r.usageLimitType,
        validityTypeSnapshot: r.validityTypeSnapshot,
        validityDaysSnapshot: r.validityDaysSnapshot,
        purchaseDate: formatDateOnly(r.purchaseDate),
        expiryDate: formatDateOnly(r.expiryDate),
        daysRemaining: daysLeft,
        isExpiringSoon: r.status === 'active' && daysLeft >= 0 && daysLeft <= 7,
        status: r.status,
        cancelledAt: r.cancelledAt,
        cancellationReason: r.cancellationReason,
        invoiceId: r.invoiceId,
        customer: r.customer,
        branch: r.branch,
        items: itemsSummary,
        createdAt: r.createdAt,
      };
    });

    return createPaginatedResponse(mapped, total, page, limit);
  }

  /**
   * Module 15 customer contract: lists all package purchases owned by a given customerId in the org.
   */
  async listCustomerPurchases(
    organizationId: string,
    customerId: string,
    query: QueryPurchasesDto,
    user: AuthenticatedUser,
  ) {
    return this.listPurchases(
      organizationId,
      { ...query, customerId },
      user,
    );
  }

  /**
   * Returns complete immutable purchase detail, itemized remaining balances, and chronological usage ledger.
   */
  async getPurchaseDetail(
    organizationId: string,
    purchaseId: string,
    user?: AuthenticatedUser,
  ) {
    await this.expiryService.reconcileExpiredPurchases(organizationId);

    const purchase = await this.prisma.sms_customerPackagePurchases.findFirst({
      where: { id: purchaseId, organizationId },
      select: {
        id: true,
        organizationId: true,
        packageId: true,
        customerId: true,
        branchId: true,
        invoiceId: true,
        packageNameSnapshot: true,
        packageSlugSnapshot: true,
        catalogPriceSnapshot: true,
        pricePaidAmount: true,
        usageLimitType: true,
        validityTypeSnapshot: true,
        validityDaysSnapshot: true,
        purchaseDate: true,
        expiryDate: true,
        status: true,
        idempotencyKey: true,
        recordedById: true,
        cancelledAt: true,
        cancelledById: true,
        cancellationReason: true,
        createdAt: true,
        updatedAt: true,
        customer: {
          select: {
            id: true,
            fullName: true,
            phoneCountryCode: true,
            phoneNumber: true,
            email: true,
          },
        },
        branch: { select: { id: true, name: true, code: true } },
        recordedBy: { select: { id: true, displayName: true } },
        cancelledBy: { select: { id: true, displayName: true } },
        purchaseItems: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            serviceId: true,
            serviceNameSnapshot: true,
            serviceSlugSnapshot: true,
            serviceCategoryNameSnapshot: true,
            serviceDurationSnapshot: true,
            quantityIncluded: true,
            servicePriceSnapshot: true,
          },
        },
        customerPackageUsageLogs: {
          orderBy: [{ usedAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            purchaseItemId: true,
            serviceId: true,
            branchId: true,
            staffId: true,
            appointmentId: true,
            quantityUsed: true,
            usedAt: true,
            isReversed: true,
            reversedAt: true,
            reversalReason: true,
            idempotencyKey: true,
            branch: { select: { id: true, name: true, code: true } },
            recordedBy: { select: { id: true, displayName: true } },
            reversedBy: { select: { id: true, displayName: true } },
            staff: {
              select: {
                id: true,
                user: { select: { displayName: true } },
              },
            },
          },
        },
      },
    });

    if (!purchase) {
      throw new NotFoundException('Customer package purchase not found');
    }

    if (user) {
      const scope = await this.branchAvailabilityService.getBranchScopeContext(
        user,
        'service_packages.purchase_history',
      );
      if (!scope.isAllBranches && !scope.allowedBranchIds.includes(purchase.branchId)) {
        throw new ForbiddenException({
          code: 'BRANCH_SCOPE_DENIED',
          message: 'You do not have permission to view purchases from another branch',
        });
      }
    }

    const timezone = await resolveOrganizationTimezone(this.prisma, organizationId);
    const orgToday = getOrgTodayDate(timezone);

    const nonReversedByService = new Map<string, number>();
    for (const log of purchase.customerPackageUsageLogs) {
      if (!log.isReversed) {
        nonReversedByService.set(
          log.serviceId,
          (nonReversedByService.get(log.serviceId) ?? 0) + log.quantityUsed,
        );
      }
    }

    const totalValidityDays = Math.max(
      1,
      daysUntilExpiry(purchase.expiryDate, purchase.purchaseDate) + 1,
    );
    const elapsedDays = Math.max(
      0,
      daysUntilExpiry(orgToday, purchase.purchaseDate),
    );

    const settlement = computePurchaseSettlement({
      usageLimitType: purchase.usageLimitType,
      pricePaidAmount: purchase.pricePaidAmount,
      items: purchase.purchaseItems,
      nonReversedUsageByService: nonReversedByService,
      elapsedDays,
      totalValidityDays,
    });

    const items = purchase.purchaseItems.map((item) => {
      const used = nonReversedByService.get(item.serviceId) ?? 0;
      return {
        id: item.id,
        serviceId: item.serviceId,
        serviceName: item.serviceNameSnapshot,
        serviceSlug: item.serviceSlugSnapshot,
        serviceCategoryName: item.serviceCategoryNameSnapshot,
        serviceDurationSnapshot: item.serviceDurationSnapshot,
        quantityIncluded: item.quantityIncluded,
        quantityUsed: used,
        quantityRemaining:
          item.quantityIncluded !== null ? Math.max(0, item.quantityIncluded - used) : null,
        servicePriceSnapshot: decimalToAmount(item.servicePriceSnapshot),
      };
    });

    return {
      id: purchase.id,
      packageId: purchase.packageId,
      packageName: purchase.packageNameSnapshot,
      packageSlug: purchase.packageSlugSnapshot,
      catalogPriceSnapshot: decimalToAmount(purchase.catalogPriceSnapshot),
      pricePaidAmount: decimalToAmount(purchase.pricePaidAmount),
      usageLimitType: purchase.usageLimitType,
      validityTypeSnapshot: purchase.validityTypeSnapshot,
      validityDaysSnapshot: purchase.validityDaysSnapshot,
      purchaseDate: formatDateOnly(purchase.purchaseDate),
      expiryDate: formatDateOnly(purchase.expiryDate),
      daysRemaining: daysUntilExpiry(purchase.expiryDate, orgToday),
      status: purchase.status,
      invoiceId: purchase.invoiceId,
      recordedBy: purchase.recordedBy,
      cancelledAt: purchase.cancelledAt,
      cancelledBy: purchase.cancelledBy,
      cancellationReason: purchase.cancellationReason,
      customer: purchase.customer,
      branch: purchase.branch,
      items,
      settlement,
      usageLogs: purchase.customerPackageUsageLogs.map((u) => ({
        id: u.id,
        purchaseItemId: u.purchaseItemId,
        serviceId: u.serviceId,
        serviceName:
          purchase.purchaseItems.find((i) => i.serviceId === u.serviceId)?.serviceNameSnapshot ?? null,
        branch: u.branch,
        staffName: u.staff?.user?.displayName ?? null,
        staffId: u.staffId,
        appointmentId: u.appointmentId,
        quantityUsed: u.quantityUsed,
        usedAt: u.usedAt,
        usedBy: u.recordedBy,
        isReversed: u.isReversed,
        reversedAt: u.reversedAt,
        reversedBy: u.reversedBy,
        reversalReason: u.reversalReason,
      })),
      createdAt: purchase.createdAt,
      updatedAt: purchase.updatedAt,
    };
  }

  /**
   * Computes exact integer-paise refundable settlement preview prior to cancellation / Module 28 refund.
   */
  async getCancellationSettlementPreview(organizationId: string, purchaseId: string) {
    const detail = await this.getPurchaseDetail(organizationId, purchaseId);
    return {
      purchaseId: detail.id,
      status: detail.status,
      canCancel: detail.status !== 'cancelled',
      packageName: detail.packageName,
      customer: detail.customer,
      ...detail.settlement,
    };
  }

  /**
   * Cancels a customer package purchase (OWNER / Module 28 POS settlement contract).
   * Enforces refundable ceiling and records immutable cancellation audit trail.
   */
  async cancelPurchase(
    organizationId: string,
    purchaseId: string,
    dto: CancelPurchaseDto,
    user: AuthenticatedUser,
    externalTx?: Prisma.TransactionClient,
    ipAddress?: string,
  ) {
    const trimmedKey = dto.idempotencyKey.trim();

    const runInTx = async (tx: Prisma.TransactionClient) => {
      // 0. TC-22 Rank #1 Currency Share Lock
      const orgCurrency = await acquireOrganizationCurrencyShareLock(tx, organizationId);

      // 1. TC-19 Cross-purchase idempotency conflict check
      const conflictingKey = await tx.sms_customerPackagePurchases.findFirst({
        where: {
          organizationId,
          cancellationIdempotencyKey: trimmedKey,
          id: { not: purchaseId },
        },
        select: { id: true },
      });
      if (conflictingKey) {
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_CONFLICT',
          message: 'This cancellation idempotencyKey has already been used for a different package purchase',
        });
      }

      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          customerId: string;
          branchId: string;
          invoiceId: string | null;
          packageNameSnapshot: string;
          status: sms_customerPackagePurchases_status;
          pricePaidAmount: Prisma.Decimal;
          approvedRefundAmount: Prisma.Decimal | null;
          refundCurrencyCode: string | null;
          cancellationIdempotencyKey: string | null;
          cancelledAt: Date | null;
          cancellationReason: string | null;
          usageLimitType: sms_servicePackages_usageLimitType;
          purchaseDate: Date;
          expiryDate: Date;
        }>
      >`
        SELECT "id", "customerId", "branchId", "invoiceId", "packageNameSnapshot",
               "status", "pricePaidAmount", "approvedRefundAmount", "refundCurrencyCode",
               "cancellationIdempotencyKey", "cancelledAt", "cancellationReason",
               "usageLimitType", "purchaseDate", "expiryDate"
        FROM "sms_customerPackagePurchases"
        WHERE "id" = ${purchaseId}::uuid
          AND "organizationId" = ${organizationId}::uuid
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Customer package purchase not found');
      }

      const purchase = locked[0];

      const [items, logs, timezone] = await Promise.all([
        tx.sms_customerPackagePurchaseItems.findMany({
          where: { organizationId, packagePurchaseId: purchaseId },
          select: {
            serviceId: true,
            quantityIncluded: true,
            servicePriceSnapshot: true,
          },
        }),
        tx.sms_customerPackageUsageLogs.findMany({
          where: { organizationId, packagePurchaseId: purchaseId, isReversed: false },
          select: { serviceId: true, quantityUsed: true },
        }),
        resolveOrganizationTimezone(tx, organizationId),
      ]);

      const nonReversedByService = new Map<string, number>();
      for (const l of logs) {
        nonReversedByService.set(
          l.serviceId,
          (nonReversedByService.get(l.serviceId) ?? 0) + l.quantityUsed,
        );
      }

      const orgToday = getOrgTodayDate(timezone);
      const settlement = computePurchaseSettlement({
        usageLimitType: purchase.usageLimitType,
        pricePaidAmount: purchase.pricePaidAmount,
        items,
        nonReversedUsageByService: nonReversedByService,
        elapsedDays: Math.max(0, daysUntilExpiry(orgToday, purchase.purchaseDate)),
        totalValidityDays: Math.max(
          1,
          daysUntilExpiry(purchase.expiryDate, purchase.purchaseDate) + 1,
        ),
      });

      if (purchase.status === sms_customerPackagePurchases_status.cancelled) {
        if (
          purchase.cancellationIdempotencyKey &&
          purchase.cancellationIdempotencyKey === trimmedKey
        ) {
          const storedRefundMinor = CommonMoneyUtil.decimalToMinorUnits(
            purchase.approvedRefundAmount ?? 0,
            orgCurrency.currencyDecimalPlaces,
          );
          if (dto.refundAmount !== undefined) {
            const requestedReplayMinor = CommonMoneyUtil.decimalToMinorUnits(
              dto.refundAmount,
              orgCurrency.currencyDecimalPlaces,
            );
            if (requestedReplayMinor !== storedRefundMinor) {
              throw new ConflictException({
                code: 'IDEMPOTENCY_KEY_CONFLICT',
                message: 'Idempotency key replay payload mismatch on refundAmount',
              });
            }
          }
          return {
            purchaseId,
            status: 'cancelled',
            approvedRefundAmount: CommonMoneyUtil.minorUnitsToNumber(
              storedRefundMinor,
              orgCurrency.currencyDecimalPlaces,
            ),
            refundCurrencyCode: purchase.refundCurrencyCode,
            cancelledAt: purchase.cancelledAt,
            cancellationReason: purchase.cancellationReason,
            settlement,
            idempotentReplay: true,
          };
        }

        throw new ConflictException({
          code: 'PURCHASE_ALREADY_CANCELLED',
          message: 'This package purchase has already been cancelled',
        });
      }

      const maxRefundableMinor = CommonMoneyUtil.decimalToMinorUnits(
        settlement.maxRefundableAmount,
        orgCurrency.currencyDecimalPlaces,
      );
      const paidMinor = CommonMoneyUtil.decimalToMinorUnits(
        purchase.pricePaidAmount,
        orgCurrency.currencyDecimalPlaces,
      );
      const requestedRefundMinor =
        dto.refundAmount !== undefined
          ? CommonMoneyUtil.decimalToMinorUnits(
              dto.refundAmount,
              orgCurrency.currencyDecimalPlaces,
            )
          : maxRefundableMinor;

      if (requestedRefundMinor > maxRefundableMinor) {
        throw new BadRequestException({
          code: 'REFUND_EXCEEDS_SETTLEMENT_CAP',
          message: `Requested refund amount (${CommonMoneyUtil.minorUnitsToDecimalString(requestedRefundMinor, orgCurrency.currencyDecimalPlaces)}) exceeds maximum unconsumed refundable value (${CommonMoneyUtil.minorUnitsToDecimalString(maxRefundableMinor, orgCurrency.currencyDecimalPlaces)})`,
        });
      }

      const refundDecimalString = CommonMoneyUtil.minorUnitsToDecimalString(
        requestedRefundMinor,
        orgCurrency.currencyDecimalPlaces,
      );
      const now = new Date();
      try {
        await tx.sms_customerPackagePurchases.update({
          where: { id: purchaseId },
          data: {
            status: sms_customerPackagePurchases_status.cancelled,
            cancelledAt: now,
            cancelledById: user.id,
            cancellationReason: dto.reason.trim(),
            approvedRefundAmount: new Prisma.Decimal(refundDecimalString),
            refundCurrencyCode: orgCurrency.currencyCode,
            cancellationIdempotencyKey: trimmedKey,
          },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            message: 'Concurrent cancellation idempotency key conflict',
          });
        }
        throw err;
      }

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: purchaseId,
          action: 'PACKAGE_PURCHASE_CANCELLED',
          oldValue: { status: purchase.status },
          newValue: {
            status: 'cancelled',
            reason: dto.reason.trim(),
            approvedRefundAmount: CommonMoneyUtil.minorUnitsToNumber(
              requestedRefundMinor,
              orgCurrency.currencyDecimalPlaces,
            ),
            refundCurrencyCode: orgCurrency.currencyCode,
            cancellationIdempotencyKey: trimmedKey,
            maxRefundableAmount: settlement.maxRefundableAmount,
            consumedValueAmount: settlement.consumedValueAmount,
          },
          ipAddress,
        },
        tx,
      );

      // Module 16 CRM Timeline: preserve historical package_purchased row unvoided; emit package_cancelled
      await this.crmIngestion?.recordEventInTx(tx, {
        organizationId,
        customerId: purchase.customerId,
        branchId: purchase.branchId,
        eventType: sms_customerTimelineEvents_eventType.package_cancelled,
        eventCategory: sms_customerTimelineEvents_category.packages,
        sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
        isPortalEligible: true,
        eventSourceModule: 'service_packages',
        sourceRecordId: purchaseId,
        idempotencyKey: `m12:pkg_cancel:${purchaseId}`,
        eventSummary: `Cancelled package "${purchase.packageNameSnapshot}"`,
        metadata: {
          packagePurchaseId: purchaseId,
          packageName: purchase.packageNameSnapshot,
          reason: dto.reason.trim(),
        },
        occurredAt: now,
        actorUserId: user.id,
      });

      if (requestedRefundMinor > 0n) {
        const isFullRefund = paidMinor > 0n && requestedRefundMinor === paidMinor;
        await this.crmIngestion?.recordEventInTx(tx, {
          organizationId,
          customerId: purchase.customerId,
          branchId: purchase.branchId,
          eventType: sms_customerTimelineEvents_eventType.refund_issued,
          eventCategory: sms_customerTimelineEvents_category.payments,
          sensitivityTier: sms_customerTimelineEvents_sensitivityTier.financial,
          isPortalEligible: true,
          eventSourceModule: 'service_packages',
          sourceRecordId: purchaseId,
          idempotencyKey: `m12:pkg_cancel_refund:${purchaseId}`,
          eventSummary: `Package refund approved for "${purchase.packageNameSnapshot}"`,
          eventAmount: refundDecimalString,
          currencyCode: orgCurrency.currencyCode,
          currencyDecimalPlaces: orgCurrency.currencyDecimalPlaces,
          metadata: {
            packagePurchaseId: purchaseId,
            packageName: purchase.packageNameSnapshot,
            isFullRefund,
            invoiceId: purchase.invoiceId,
          },
          occurredAt: now,
          actorUserId: user.id,
          ...(purchase.invoiceId == null
            ? {
                metricsDelta: {
                  currencyCode: orgCurrency.currencyCode,
                  currencyDecimalPlaces: orgCurrency.currencyDecimalPlaces,
                  refundedDeltaMinor: requestedRefundMinor,
                  netSpendDeltaMinor: -requestedRefundMinor,
                  activePaidTxCountDelta: isFullRefund ? -1 : 0,
                },
              }
            : {}),
        });
      }

      return {
        purchaseId,
        status: 'cancelled',
        approvedRefundAmount: CommonMoneyUtil.minorUnitsToNumber(
          requestedRefundMinor,
          orgCurrency.currencyDecimalPlaces,
        ),
        refundCurrencyCode: orgCurrency.currencyCode,
        cancelledAt: now,
        cancellationReason: dto.reason.trim(),
        settlement,
        idempotentReplay: false,
      };
    };

    return externalTx
      ? runInTx(externalTx)
      : this.prisma.$transaction(runInTx, { maxWait: 5000, timeout: 10000 });
  }

  /**
   * Module 48 Reporting Contract: returns bounded package sales, status breakdown, and redemption stats.
   */
  async getPackageAnalyticsSummary(
    organizationId: string,
    branchId?: string,
    dateRange?: { from?: string; to?: string },
  ) {
    const where: Prisma.sms_customerPackagePurchasesWhereInput = {
      organizationId,
      ...(branchId ? { branchId } : {}),
      ...(dateRange?.from || dateRange?.to
        ? {
            purchaseDate: {
              ...(dateRange.from ? { gte: parseDateOnly(dateRange.from, 'from') } : {}),
              ...(dateRange.to ? { lte: parseDateOnly(dateRange.to, 'to') } : {}),
            },
          }
        : {}),
    };

    const [byStatus, topPackages, totalUsageLogs] = await Promise.all([
      this.prisma.sms_customerPackagePurchases.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
        _sum: { pricePaidAmount: true },
      }),
      this.prisma.sms_customerPackagePurchases.groupBy({
        by: ['packageId', 'packageNameSnapshot'],
        where,
        _count: { _all: true },
        _sum: { pricePaidAmount: true },
        orderBy: { _count: { packageId: 'desc' } },
        take: 10,
      }),
      this.prisma.sms_customerPackageUsageLogs.count({
        where: {
          organizationId,
          ...(branchId ? { branchId } : {}),
          isReversed: false,
        },
      }),
    ]);

    return {
      organizationId,
      branchId: branchId ?? null,
      statusBreakdown: byStatus.map((row) => ({
        status: row.status,
        count: row._count._all,
        revenueAmount: decimalToAmount(row._sum.pricePaidAmount),
      })),
      topPackages: topPackages.map((row) => ({
        packageId: row.packageId,
        packageName: row.packageNameSnapshot,
        purchasesCount: row._count._all,
        revenueAmount: decimalToAmount(row._sum.pricePaidAmount),
      })),
      totalNonReversedRedemptions: totalUsageLogs,
    };
  }
}
