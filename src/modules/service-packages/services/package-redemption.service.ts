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
  sms_branches_status,
  sms_customerPackagePurchases_status,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
  sms_servicePackages_usageLimitType,
  sms_services_status,
} from '@prisma/client';
import {
  CUSTOMER_CRM_INGESTION_SERVICE,
  type ICustomerCrmIngestionService,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import {
  RedeemPackageDto,
  ReverseRedemptionDto,
} from '../dto/purchase-redemption.dto';
import {
  formatDateOnly,
  getOrgTodayDate,
  isExpiredOnOrgDate,
  resolveOrganizationTimezone,
} from '../utils/package-date.util';
import { PackageAuditService } from './package-audit.service';
import { PackageBranchAvailabilityService } from './package-branch-availability.service';
import { PackageExpiryService } from './package-expiry.service';

@Injectable()
export class PackageRedemptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: PackageAuditService,
    private readonly branchAvailabilityService: PackageBranchAvailabilityService,
    private readonly expiryService: PackageExpiryService,
    @Optional()
    @Inject(CUSTOMER_CRM_INGESTION_SERVICE)
    private readonly crmIngestion?: ICustomerCrmIngestionService,
  ) {}

  /**
   * Executes a transaction with bounded retries on PostgreSQL serialization/deadlock errors (P2034).
   */
  private async runWithSerializationRetry<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    let attempt = 0;
    const maxAttempts = 3;
    while (true) {
      attempt++;
      try {
        return await this.prisma.$transaction(fn, {
          maxWait: 5000,
          timeout: 10000,
        });
      } catch (err) {
        const isRetryable =
          err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034';
        if (isRetryable && attempt < maxAttempts) {
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * Checks whether a service is offered and non-discontinued at a specific branch.
   */
  private async assertBranchOffersService(
    tx: Prisma.TransactionClient,
    organizationId: string,
    serviceId: string,
    branchId: string,
  ): Promise<{ serviceName: string }> {
    const service = await tx.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
      select: { id: true, name: true, status: true },
    });

    if (!service) {
      throw new NotFoundException('Service not found in your organization');
    }
    if (service.status === sms_services_status.discontinued) {
      throw new BadRequestException({
        code: 'SERVICE_DISCONTINUED',
        message: `Service "${service.name}" has been discontinued and cannot be redeemed`,
      });
    }

    const [explicitRow, anyRestrictionCount] = await Promise.all([
      tx.sms_serviceBranchAvailability.findUnique({
        where: { serviceId_branchId: { serviceId, branchId } },
        select: { isAvailable: true },
      }),
      tx.sms_serviceBranchAvailability.count({
        where: { serviceId },
      }),
    ]);

    const isOffered = explicitRow ? explicitRow.isAvailable : anyRestrictionCount === 0;
    if (!isOffered) {
      throw new BadRequestException({
        code: 'SERVICE_NOT_OFFERED_AT_BRANCH',
        message: `Service "${service.name}" is not offered at the redeeming branch`,
      });
    }

    return { serviceName: service.name };
  }

  /**
   * Module 18 Appointment & Counter Contract: returns eligible active customer packages containing serviceId.
   */
  async getEligiblePackagesForService(
    organizationId: string,
    customerId: string,
    serviceId: string,
    branchId?: string,
    user?: AuthenticatedUser,
  ) {
    await this.expiryService.reconcileExpiredPurchases(organizationId);

    if (user && branchId) {
      const scope = await this.branchAvailabilityService.getBranchScopeContext(
        user,
        'service_packages.redeem_eligibility',
      );
      if (!scope.isAllBranches && !scope.allowedBranchIds.includes(branchId)) {
        throw new ForbiddenException({
          code: 'BRANCH_SCOPE_DENIED',
          message: 'You do not have permission to check redemption eligibility for that branch',
        });
      }
    }

    const customer = await this.prisma.sms_customers.findFirst({
      where: { id: customerId, organizationId, deletedAt: null },
      select: { id: true, fullName: true },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found in your organization');
    }

    const purchases = await this.prisma.sms_customerPackagePurchases.findMany({
      where: {
        organizationId,
        customerId,
        status: sms_customerPackagePurchases_status.active,
        purchaseItems: { some: { serviceId } },
      },
      orderBy: [{ expiryDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        packageId: true,
        packageNameSnapshot: true,
        branchId: true,
        usageLimitType: true,
        purchaseDate: true,
        expiryDate: true,
        package: {
          select: {
            servicePackageBranchAvailability: {
              select: { branchId: true, isAvailable: true },
            },
          },
        },
        purchaseItems: {
          where: { serviceId },
          select: {
            id: true,
            serviceId: true,
            serviceNameSnapshot: true,
            quantityIncluded: true,
          },
        },
      },
    });

    const purchaseIds = purchases.map((p) => p.id);
    const usageTotals =
      purchaseIds.length > 0
        ? await this.prisma.sms_customerPackageUsageLogs.groupBy({
            by: ['packagePurchaseId'],
            where: {
              organizationId,
              packagePurchaseId: { in: purchaseIds },
              serviceId,
              isReversed: false,
            },
            _sum: { quantityUsed: true },
          })
        : [];
    const usedMap = new Map(
      usageTotals.map((u) => [u.packagePurchaseId, u._sum.quantityUsed ?? 0]),
    );

    let serviceOfferedAtBranch = true;
    if (branchId) {
      const [explicitRow, totalRestrictions, service] = await Promise.all([
        this.prisma.sms_serviceBranchAvailability.findUnique({
          where: { serviceId_branchId: { serviceId, branchId } },
          select: { isAvailable: true },
        }),
        this.prisma.sms_serviceBranchAvailability.count({ where: { serviceId } }),
        this.prisma.sms_services.findFirst({
          where: { id: serviceId, organizationId, deletedAt: null },
          select: { status: true },
        }),
      ]);
      if (!service || service.status === sms_services_status.discontinued) {
        serviceOfferedAtBranch = false;
      } else {
        serviceOfferedAtBranch = explicitRow
          ? explicitRow.isAvailable
          : totalRestrictions === 0;
      }
    }

    const eligiblePackages = purchases
      .map((p) => {
        const item = p.purchaseItems[0];
        const usedQty = usedMap.get(p.id) ?? 0;
        const remaining =
          p.usageLimitType === sms_servicePackages_usageLimitType.fixed_count
            ? Math.max(0, (item.quantityIncluded ?? 0) - usedQty)
            : null;

        let validAtBranch = true;
        if (branchId) {
          const allRules = p.package.servicePackageBranchAvailability;
          const pkgBranchRule = allRules.find((b) => b.branchId === branchId);
          const pkgAllowsBranch =
            allRules.length === 0 ? true : Boolean(pkgBranchRule?.isAvailable);
          validAtBranch =
            serviceOfferedAtBranch && (pkgAllowsBranch || p.branchId === branchId);
        }

        const hasCredits =
          p.usageLimitType === sms_servicePackages_usageLimitType.unlimited_within_validity ||
          (remaining !== null && remaining > 0);

        return {
          packagePurchaseId: p.id,
          packageId: p.packageId,
          packageName: p.packageNameSnapshot,
          usageLimitType: p.usageLimitType,
          purchaseBranchId: p.branchId,
          purchaseDate: formatDateOnly(p.purchaseDate),
          expiryDate: formatDateOnly(p.expiryDate),
          purchaseItemId: item.id,
          serviceId: item.serviceId,
          serviceName: item.serviceNameSnapshot,
          quantityIncluded: item.quantityIncluded,
          quantityUsed: usedQty,
          quantityRemaining: remaining,
          eligibleAtBranch: validAtBranch,
          eligible: validAtBranch && hasCredits,
        };
      })
      .filter((entry) => entry.eligible);

    return {
      customerId: customer.id,
      customerName: customer.fullName,
      serviceId,
      branchId: branchId ?? null,
      serviceOfferedAtBranch,
      eligiblePackages,
    };
  }

  /**
   * Redeems one or more service sessions from a customer package purchase atomically and idempotently.
   */
  async redeem(
    organizationId: string,
    purchaseId: string,
    dto: RedeemPackageDto,
    user: AuthenticatedUser,
    externalTx?: Prisma.TransactionClient,
    ipAddress?: string,
  ) {
    const scope = await this.branchAvailabilityService.getBranchScopeContext(
      user,
      'service_packages.redeem',
    );

    const redeemingBranchId =
      dto.branchId ||
      (scope.allowedBranchIds.length === 1 ? scope.allowedBranchIds[0] : undefined);

    if (!redeemingBranchId) {
      throw new BadRequestException({
        code: 'BRANCH_ID_REQUIRED',
        message: 'branchId is required for package redemption',
      });
    }

    if (!scope.isAllBranches && !scope.allowedBranchIds.includes(redeemingBranchId)) {
      throw new ForbiddenException({
        code: 'BRANCH_SCOPE_DENIED',
        message: 'You are not authorized to redeem packages at this branch',
      });
    }

    await this.expiryService.reconcileExpiredPurchases(organizationId, user.id);

    const quantityUsed = dto.quantityUsed ?? 1;
    const idempotencyKey = dto.idempotencyKey.trim();

    const executeInTx = async (tx: Prisma.TransactionClient) => {
      // 1. Idempotency check
      const existingByKey = await tx.sms_customerPackageUsageLogs.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId,
            idempotencyKey,
          },
        },
        select: {
          id: true,
          packagePurchaseId: true,
          purchaseItemId: true,
          serviceId: true,
          branchId: true,
          staffId: true,
          appointmentId: true,
          quantityUsed: true,
          usedAt: true,
          isReversed: true,
        },
      });

      if (existingByKey) {
        if (
          existingByKey.packagePurchaseId !== purchaseId ||
          existingByKey.serviceId !== dto.serviceId ||
          existingByKey.branchId !== redeemingBranchId ||
          existingByKey.quantityUsed !== quantityUsed
        ) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            message: 'Idempotency key already belongs to a different redemption payload',
          });
        }
        return { usageLog: existingByKey, idempotentReplay: true };
      }

      // 2. Lock purchase row
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          packageId: string;
          customerId: string;
          branchId: string;
          packageNameSnapshot: string;
          usageLimitType: sms_servicePackages_usageLimitType;
          expiryDate: Date;
          status: sms_customerPackagePurchases_status;
        }>
      >`
        SELECT "id", "packageId", "customerId", "branchId", "packageNameSnapshot",
               "usageLimitType", "expiryDate", "status"
        FROM "sms_customerPackagePurchases"
        WHERE "id" = ${purchaseId}::uuid
          AND "organizationId" = ${organizationId}::uuid
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Customer package purchase not found');
      }
      const purchase = locked[0];

      // 3. Status & timezone expiry guard
      if (purchase.status === sms_customerPackagePurchases_status.cancelled) {
        throw new BadRequestException({
          code: 'PACKAGE_CANCELLED',
          message: 'Cannot redeem sessions from a cancelled package purchase',
        });
      }
      if (purchase.status === sms_customerPackagePurchases_status.expired) {
        throw new BadRequestException({
          code: 'PACKAGE_EXPIRED',
          message: 'This package purchase has expired and cannot be redeemed',
        });
      }
      const timezone = await resolveOrganizationTimezone(tx, organizationId);
      const orgToday = getOrgTodayDate(timezone);
      if (isExpiredOnOrgDate(purchase.expiryDate, orgToday)) {
        throw new BadRequestException({
          code: 'PACKAGE_EXPIRED',
          message: `Package expired on ${formatDateOnly(purchase.expiryDate)}`,
        });
      }
      if (purchase.status === sms_customerPackagePurchases_status.fully_used) {
        throw new ConflictException({
          code: 'PACKAGE_FULLY_USED',
          message: 'All service sessions in this package have already been consumed',
        });
      }

      // 4. Verify redeeming branch & Module 11 service offering
      const branch = await tx.sms_branches.findFirst({
        where: {
          id: redeemingBranchId,
          organizationId,
          deletedAt: null,
          status: sms_branches_status.active,
        },
        select: { id: true, name: true },
      });
      if (!branch) {
        throw new NotFoundException('Redeeming branch not found in your organization');
      }

      await this.assertBranchOffersService(tx, organizationId, dto.serviceId, redeemingBranchId);

      if (redeemingBranchId !== purchase.branchId) {
        const [totalRules, pkgBranchRule] = await Promise.all([
          tx.sms_servicePackageBranchAvailability.count({
            where: { packageId: purchase.packageId },
          }),
          tx.sms_servicePackageBranchAvailability.findUnique({
            where: {
              packageId_branchId: {
                packageId: purchase.packageId,
                branchId: redeemingBranchId,
              },
            },
            select: { isAvailable: true },
          }),
        ]);

        const pkgAllowsBranch =
          totalRules === 0 ? true : Boolean(pkgBranchRule?.isAvailable);

        if (!pkgAllowsBranch) {
          throw new ForbiddenException({
            code: 'PACKAGE_NOT_VALID_AT_BRANCH',
            message: `This package is not configured for redemption at ${branch.name}`,
          });
        }
      }

      // 5. Verify optional staff belongs to org
      if (dto.staffId) {
        const staff = await tx.sms_staff.findFirst({
          where: { id: dto.staffId, organizationId, deletedAt: null },
          select: { id: true },
        });
        if (!staff) {
          throw new NotFoundException('Performing staff member not found in your organization');
        }
      }

      // 6. Verify service exists inside immutable purchase snapshot
      const allPurchaseItems = await tx.sms_customerPackagePurchaseItems.findMany({
        where: { organizationId, packagePurchaseId: purchaseId },
        select: {
          id: true,
          serviceId: true,
          serviceNameSnapshot: true,
          quantityIncluded: true,
        },
      });

      const targetItem = allPurchaseItems.find((i) => i.serviceId === dto.serviceId);
      if (!targetItem) {
        throw new BadRequestException({
          code: 'SERVICE_NOT_IN_PURCHASE_SNAPSHOT',
          message: 'The requested service is not part of this purchased package snapshot',
        });
      }

      // 7. Compute live non-reversed usage & check credit capacity for fixed_count
      const usageByService = await tx.sms_customerPackageUsageLogs.groupBy({
        by: ['serviceId'],
        where: {
          organizationId,
          packagePurchaseId: purchaseId,
          isReversed: false,
        },
        _sum: { quantityUsed: true },
      });

      const usedMap = new Map<string, number>();
      for (const u of usageByService) {
        usedMap.set(u.serviceId, u._sum.quantityUsed ?? 0);
      }

      const currentServiceUsed = usedMap.get(dto.serviceId) ?? 0;

      if (purchase.usageLimitType === sms_servicePackages_usageLimitType.fixed_count) {
        const included = targetItem.quantityIncluded ?? 0;
        const remaining = included - currentServiceUsed;
        if (quantityUsed > remaining) {
          throw new ConflictException({
            code: 'INSUFFICIENT_PACKAGE_CREDITS',
            message: `Only ${Math.max(0, remaining)} session(s) remain for "${targetItem.serviceNameSnapshot}"`,
          });
        }
      }

      // 8. Pre-check active appointment redemption before insert so normal duplicates never abort the tx
      if (dto.appointmentId) {
        const existingApptLog = await tx.sms_customerPackageUsageLogs.findFirst({
          where: {
            packagePurchaseId: purchaseId,
            serviceId: dto.serviceId,
            appointmentId: dto.appointmentId,
            isReversed: false,
          },
          select: { id: true },
        });
        if (existingApptLog) {
          throw new ConflictException({
            code: 'DUPLICATE_APPOINTMENT_REDEMPTION',
            message: 'An active package redemption already exists for this appointment and service',
          });
        }
      }

      // Insert immutable usage log (enforced by composite FK & partial unique appointment index)
      let createdLog: {
        id: string;
        packagePurchaseId: string;
        purchaseItemId: string;
        serviceId: string;
        branchId: string;
        staffId: string | null;
        appointmentId: string | null;
        quantityUsed: number;
        usedAt: Date;
        isReversed: boolean;
      };

      try {
        createdLog = await tx.sms_customerPackageUsageLogs.create({
          data: {
            organizationId,
            packagePurchaseId: purchaseId,
            purchaseItemId: targetItem.id,
            serviceId: dto.serviceId,
            branchId: redeemingBranchId,
            staffId: dto.staffId ?? null,
            appointmentId: dto.appointmentId ?? null,
            quantityUsed,
            recordedById: user.id,
            idempotencyKey,
          },
          select: {
            id: true,
            packagePurchaseId: true,
            purchaseItemId: true,
            serviceId: true,
            branchId: true,
            staffId: true,
            appointmentId: true,
            quantityUsed: true,
            usedAt: true,
            isReversed: true,
          },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          // Query non-aborted client after unique constraint violation in PostgreSQL tx
          const racedKey = await this.prisma.sms_customerPackageUsageLogs.findUnique({
            where: {
              organizationId_idempotencyKey: { organizationId, idempotencyKey },
            },
            select: {
              id: true,
              packagePurchaseId: true,
              purchaseItemId: true,
              serviceId: true,
              branchId: true,
              staffId: true,
              appointmentId: true,
              quantityUsed: true,
              usedAt: true,
              isReversed: true,
            },
          });
          if (racedKey) {
            return { usageLog: racedKey, idempotentReplay: true };
          }
          throw new ConflictException({
            code: 'DUPLICATE_APPOINTMENT_REDEMPTION',
            message: 'An active package redemption already exists for this appointment and service',
          });
        }
        throw err;
      }

      // 9. Update purchase status ONLY if fixed_count and all included services reached 0 remaining
      let nextStatus: sms_customerPackagePurchases_status = purchase.status;
      if (purchase.usageLimitType === sms_servicePackages_usageLimitType.fixed_count) {
        usedMap.set(dto.serviceId, currentServiceUsed + quantityUsed);
        const allConsumed = allPurchaseItems.every((item) => {
          const used = usedMap.get(item.serviceId) ?? 0;
          return used >= (item.quantityIncluded ?? 0);
        });
        if (allConsumed) {
          nextStatus = sms_customerPackagePurchases_status.fully_used;
          await tx.sms_customerPackagePurchases.update({
            where: { id: purchaseId },
            data: { status: nextStatus },
          });
        }
      }

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: purchaseId,
          action: 'PACKAGE_SERVICE_REDEEMED',
          oldValue: { status: purchase.status },
          newValue: {
            usageLogId: createdLog.id,
            serviceId: dto.serviceId,
            serviceName: targetItem.serviceNameSnapshot,
            quantityUsed,
            branchId: redeemingBranchId,
            appointmentId: dto.appointmentId ?? null,
            nextStatus,
          },
          ipAddress,
        },
        tx,
      );

      await this.crmIngestion?.recordEventInTx(tx, {
        organizationId,
        customerId: purchase.customerId,
        branchId: redeemingBranchId,
        eventType: sms_customerTimelineEvents_eventType.package_redeemed,
        eventCategory: sms_customerTimelineEvents_category.packages,
        sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
        isPortalEligible: true,
        eventSourceModule: 'service_packages',
        sourceRecordId: createdLog.id,
        idempotencyKey: `m12:pkg_redeem:${createdLog.id}`,
        eventSummary: `Redeemed ${quantityUsed} session(s) of "${targetItem.serviceNameSnapshot}" from "${purchase.packageNameSnapshot}"`,
        metadata: {
          packagePurchaseId: purchaseId,
          packageName: purchase.packageNameSnapshot,
          usageLogId: createdLog.id,
          serviceId: dto.serviceId,
          serviceName: targetItem.serviceNameSnapshot,
          quantityUsed,
        },
        occurredAt: createdLog.usedAt,
        actorUserId: user.id,
      });

      return { usageLog: createdLog, idempotentReplay: false };
    };

    const { usageLog, idempotentReplay } = externalTx
      ? await executeInTx(externalTx)
      : await this.runWithSerializationRetry(executeInTx);

    const updatedPurchase = await this.prisma.sms_customerPackagePurchases.findFirst({
      where: { id: purchaseId, organizationId },
      select: {
        id: true,
        status: true,
        usageLimitType: true,
        expiryDate: true,
      },
    });

    return {
      usageLog,
      purchaseStatus: updatedPurchase?.status ?? null,
      idempotentReplay,
    };
  }

  /**
   * Module 18 Appointment Checkout Hook.
   */
  async redeemForAppointment(
    organizationId: string,
    appointmentId: string,
    packagePurchaseId: string,
    serviceId: string,
    branchId: string,
    user: AuthenticatedUser,
    staffId?: string,
    externalTx?: Prisma.TransactionClient,
  ) {
    return this.redeem(
      organizationId,
      packagePurchaseId,
      {
        serviceId,
        branchId,
        staffId: staffId ?? null,
        appointmentId,
        quantityUsed: 1,
        idempotencyKey: `appt:${appointmentId}:${packagePurchaseId}:${serviceId}`,
      },
      user,
      externalTx,
    );
  }

  /**
   * Reverses an erroneous or cancelled redemption with strict status & expiry recalculation.
   * NEVER reactivates an expired or cancelled purchase.
   */
  async reverseRedemption(
    organizationId: string,
    purchaseId: string,
    usageLogId: string,
    dto: ReverseRedemptionDto,
    user: AuthenticatedUser,
    externalTx?: Prisma.TransactionClient,
    ipAddress?: string,
  ) {
    const scope = await this.branchAvailabilityService.getBranchScopeContext(
      user,
      'service_packages.reverse_redemption',
    );

    const executeInTx = async (tx: Prisma.TransactionClient) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          customerId: string;
          branchId: string;
          packageNameSnapshot: string;
          status: sms_customerPackagePurchases_status;
          expiryDate: Date;
          usageLimitType: sms_servicePackages_usageLimitType;
        }>
      >`
        SELECT "id", "customerId", "branchId", "packageNameSnapshot", "status", "expiryDate", "usageLimitType"
        FROM "sms_customerPackagePurchases"
        WHERE "id" = ${purchaseId}::uuid
          AND "organizationId" = ${organizationId}::uuid
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Customer package purchase not found');
      }

      const purchase = locked[0];
      if (purchase.status === sms_customerPackagePurchases_status.cancelled) {
        throw new ConflictException({
          code: 'PACKAGE_CANCELLED_REVERSAL_BLOCKED',
          message: 'Cannot reverse individual redemptions on a cancelled package purchase',
        });
      }

      const usageLog = await tx.sms_customerPackageUsageLogs.findFirst({
        where: {
          id: usageLogId,
          packagePurchaseId: purchaseId,
          organizationId,
        },
        select: {
          id: true,
          branchId: true,
          serviceId: true,
          quantityUsed: true,
          usedAt: true,
          isReversed: true,
        },
      });

      if (!usageLog) {
        throw new NotFoundException('Package usage log not found');
      }

      if (
        !scope.isAllBranches &&
        !scope.allowedBranchIds.includes(usageLog.branchId) &&
        !scope.allowedBranchIds.includes(purchase.branchId)
      ) {
        throw new ForbiddenException({
          code: 'BRANCH_SCOPE_DENIED',
          message: 'You are not authorized to reverse redemptions outside your assigned branch',
        });
      }

      if (usageLog.isReversed) {
        throw new ConflictException({
          code: 'REDEMPTION_ALREADY_REVERSED',
          message: 'This redemption entry has already been reversed',
        });
      }

      const newerNonReversed = await tx.sms_customerPackageUsageLogs.findFirst({
        where: {
          organizationId,
          packagePurchaseId: purchaseId,
          isReversed: false,
          id: { not: usageLog.id },
          OR: [
            { usedAt: { gt: usageLog.usedAt } },
            { usedAt: usageLog.usedAt, id: { gt: usageLog.id } },
          ],
        },
        select: { id: true },
      });

      if (newerNonReversed) {
        throw new ConflictException({
          code: 'NEWER_REDEMPTION_EXISTS',
          message:
            'A newer active redemption exists on this package; reverse the newest entry first to maintain ledger integrity',
        });
      }

      const now = new Date();
      await tx.sms_customerPackageUsageLogs.update({
        where: { id: usageLog.id },
        data: {
          isReversed: true,
          reversedAt: now,
          reversedById: user.id,
          reversalReason: dto.reason.trim(),
        },
      });

      const timezone = await resolveOrganizationTimezone(tx, organizationId);
      const orgToday = getOrgTodayDate(timezone);
      const pastExpiry = isExpiredOnOrgDate(purchase.expiryDate, orgToday);

      let nextStatus: sms_customerPackagePurchases_status = purchase.status;
      if (purchase.status === sms_customerPackagePurchases_status.expired) {
        nextStatus = sms_customerPackagePurchases_status.expired;
      } else if (purchase.status === sms_customerPackagePurchases_status.fully_used) {
        nextStatus = pastExpiry
          ? sms_customerPackagePurchases_status.expired
          : sms_customerPackagePurchases_status.active;
      } else if (purchase.status === sms_customerPackagePurchases_status.active && pastExpiry) {
        nextStatus = sms_customerPackagePurchases_status.expired;
      }

      if (nextStatus !== purchase.status) {
        await tx.sms_customerPackagePurchases.update({
          where: { id: purchaseId },
          data: { status: nextStatus },
        });
      }

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: purchaseId,
          action: 'PACKAGE_REDEMPTION_REVERSED',
          oldValue: { purchaseStatus: purchase.status, usageLogId: usageLog.id },
          newValue: {
            purchaseStatus: nextStatus,
            usageLogId: usageLog.id,
            serviceId: usageLog.serviceId,
            quantityRestored: usageLog.quantityUsed,
            reason: dto.reason.trim(),
          },
          ipAddress,
        },
        tx,
      );

      await this.crmIngestion?.markSourceEventVoidedInTx(tx, {
        organizationId,
        eventSourceModule: 'service_packages',
        sourceRecordId: usageLog.id,
        eventType: sms_customerTimelineEvents_eventType.package_redeemed,
        voidedAt: now,
        voidReason: dto.reason.trim(),
        actorUserId: user.id,
      });

      await this.crmIngestion?.recordEventInTx(tx, {
        organizationId,
        customerId: purchase.customerId,
        branchId: usageLog.branchId,
        eventType: sms_customerTimelineEvents_eventType.package_redemption_reversed,
        eventCategory: sms_customerTimelineEvents_category.packages,
        sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
        isPortalEligible: true,
        eventSourceModule: 'service_packages',
        sourceRecordId: usageLog.id,
        idempotencyKey: `m12:pkg_redeem_rev:${usageLog.id}`,
        eventSummary: `Reversed redemption of ${usageLog.quantityUsed} session(s) from "${purchase.packageNameSnapshot}"`,
        metadata: {
          packagePurchaseId: purchaseId,
          packageName: purchase.packageNameSnapshot,
          usageLogId: usageLog.id,
          serviceId: usageLog.serviceId,
          quantityUsed: usageLog.quantityUsed,
          reason: dto.reason.trim(),
        },
        occurredAt: now,
        actorUserId: user.id,
      });

      return {
        usageLogId: usageLog.id,
        isReversed: true,
        reversedAt: now,
        previousStatus: purchase.status,
        purchaseStatus: nextStatus,
      };
    };

    return externalTx
      ? executeInTx(externalTx)
      : this.runWithSerializationRetry(executeInTx);
  }

  /**
   * Module 18 Appointment Cancellation Hook.
   */
  async reverseAppointmentRedemption(
    organizationId: string,
    appointmentId: string,
    reason: string,
    user: AuthenticatedUser,
    externalTx?: Prisma.TransactionClient,
  ) {
    const activeLogs = await this.prisma.sms_customerPackageUsageLogs.findMany({
      where: {
        organizationId,
        appointmentId,
        isReversed: false,
      },
      orderBy: [{ usedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, packagePurchaseId: true },
    });

    const results: Array<{
      usageLogId: string;
      isReversed: boolean;
      reversedAt: Date;
      previousStatus: sms_customerPackagePurchases_status;
      purchaseStatus: sms_customerPackagePurchases_status;
    }> = [];
    for (const log of activeLogs) {
      results.push(
        await this.reverseRedemption(
          organizationId,
          log.packagePurchaseId,
          log.id,
          { reason },
          user,
          externalTx,
        ),
      );
    }
    return results;
  }
}
