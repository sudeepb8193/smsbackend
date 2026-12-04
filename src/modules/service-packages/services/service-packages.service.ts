import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_branches_status,
  sms_servicePackages_usageLimitType,
  sms_servicePackages_validityType,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { StorageService } from '../../../shared/storage/storage.service';
import { StorageFolder } from '../../../shared/storage/enums/storage-folder.enum';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { CreateServicePackageDto } from '../dto/create-package.dto';
import {
  UpdatePackageStatusDto,
  UpdateServicePackageDto,
} from '../dto/update-package.dto';
import { QueryServicePackagesDto } from '../dto/query-package.dto';
import {
  daysUntilExpiry,
  formatDateOnly,
  getOrgTodayDate,
  parseDateOnly,
  resolveOrganizationTimezone,
} from '../utils/package-date.util';
import { decimalToAmount, decimalToPaise, paiseToDecimalString } from '../utils/package-pricing.util';
import { ensureUniquePackageSlug, slugifyPackageName } from '../utils/slug.util';
import { PackageAuditService } from './package-audit.service';
import { PackageCompositionService } from './package-composition.service';
import { PackageBranchAvailabilityService } from './package-branch-availability.service';

@Injectable()
export class ServicePackagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    private readonly auditService: PackageAuditService,
    private readonly compositionService: PackageCompositionService,
    private readonly branchAvailabilityService: PackageBranchAvailabilityService,
  ) {}

  /**
   * Checks whether a package slug is available within the caller's organization.
   */
  async checkSlug(organizationId: string, slugInput: string, excludeId?: string) {
    const normalized = slugifyPackageName(slugInput || '');
    const existing = await this.prisma.sms_servicePackages.findFirst({
      where: {
        organizationId,
        slug: normalized,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });

    return {
      slug: normalized,
      available: !existing,
    };
  }

  /**
   * Lists packages with server-side filtering, pagination, savings badges, and active purchase counts.
   */
  async listPackages(
    organizationId: string,
    query: QueryServicePackagesDto,
    user: AuthenticatedUser,
  ) {
    const scope = await this.branchAvailabilityService.getBranchScopeContext(
      user,
      'service_packages.view',
    );

    if (query.branchId && !scope.isAllBranches && !scope.allowedBranchIds.includes(query.branchId)) {
      throw new ForbiddenException({
        code: 'BRANCH_SCOPE_DENIED',
        message: 'You do not have access to view packages scoped to that branch',
      });
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    const where: Prisma.sms_servicePackagesWhereInput = {
      organizationId,
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.usageLimitType ? { usageLimitType: query.usageLimitType } : {}),
      ...(query.validityType ? { validityType: query.validityType } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search.trim(), mode: 'insensitive' } },
              { description: { contains: query.search.trim(), mode: 'insensitive' } },
              { slug: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(query.branchId
        ? {
            OR: [
              { servicePackageBranchAvailability: { none: {} } },
              {
                servicePackageBranchAvailability: {
                  some: { branchId: query.branchId, isAvailable: true },
                },
              },
            ],
          }
        : {}),
    };

    const orderBy: Prisma.sms_servicePackagesOrderByWithRelationInput = {
      [query.sortBy || 'createdAt']: query.sortOrder || 'desc',
    };

    const [total, packages] = await Promise.all([
      this.prisma.sms_servicePackages.count({ where }),
      this.prisma.sms_servicePackages.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        select: {
          id: true,
          organizationId: true,
          name: true,
          slug: true,
          description: true,
          packagePriceAmount: true,
          validityType: true,
          validityDays: true,
          fixedExpiryDate: true,
          usageLimitType: true,
          imageUrl: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          servicePackageItems: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              serviceId: true,
              quantityIncluded: true,
              servicePriceSnapshot: true,
              service: {
                select: {
                  id: true,
                  name: true,
                  basePriceAmount: true,
                  baseDurationMinutes: true,
                },
              },
            },
          },
          servicePackageBranchAvailability: {
            select: { branchId: true, isAvailable: true },
          },
        },
      }),
    ]);

    const pkgIds = packages.map((p) => p.id);
    const activePurchaseCounts =
      pkgIds.length > 0
        ? await this.prisma.sms_customerPackagePurchases.groupBy({
            by: ['packageId'],
            where: {
              organizationId,
              packageId: { in: pkgIds },
              status: 'active',
            },
            _count: { _all: true },
          })
        : [];

    const purchaseCountMap = new Map<string, number>();
    for (const row of activePurchaseCounts) {
      purchaseCountMap.set(row.packageId, row._count._all);
    }

    const mapped = packages.map((pkg) => {
      const metrics = this.compositionService.computePackageMetrics(
        pkg.packagePriceAmount,
        pkg.usageLimitType,
        pkg.servicePackageItems,
      );

      const availableEverywhere = pkg.servicePackageBranchAvailability.length === 0;
      const enabledCount = pkg.servicePackageBranchAvailability.filter(
        (b) => b.isAvailable,
      ).length;

      return {
        id: pkg.id,
        name: pkg.name,
        slug: pkg.slug,
        description: pkg.description,
        packagePriceAmount: decimalToAmount(pkg.packagePriceAmount),
        validityType: pkg.validityType,
        validityDays: pkg.validityDays,
        fixedExpiryDate: pkg.fixedExpiryDate ? formatDateOnly(pkg.fixedExpiryDate) : null,
        usageLimitType: pkg.usageLimitType,
        availableEverywhere,
        enabledBranchCount: availableEverywhere ? null : enabledCount,
        imageUrl: pkg.imageUrl,
        status: pkg.status,
        activeCustomerPurchasesCount: purchaseCountMap.get(pkg.id) ?? 0,
        itemCount: pkg.servicePackageItems.length,
        items: pkg.servicePackageItems.map((item) => ({
          id: item.id,
          serviceId: item.serviceId,
          serviceName: item.service.name,
          quantityIncluded: item.quantityIncluded,
          basePriceAmount: decimalToAmount(item.service.basePriceAmount),
          baseDurationMinutes: item.service.baseDurationMinutes,
        })),
        metrics,
        createdAt: pkg.createdAt,
        updatedAt: pkg.updatedAt,
      };
    });

    return createPaginatedResponse(mapped, total, page, limit);
  }

  /**
   * Returns complete package details, composition metrics, branch availability matrix, and active purchase counts.
   */
  async getPackageDetail(organizationId: string, packageId: string) {
    const pkg = await this.prisma.sms_servicePackages.findFirst({
      where: { id: packageId, organizationId, deletedAt: null },
      select: {
        id: true,
        organizationId: true,
        name: true,
        slug: true,
        description: true,
        packagePriceAmount: true,
        validityType: true,
        validityDays: true,
        fixedExpiryDate: true,
        usageLimitType: true,
        imageUrl: true,
        status: true,
        createdById: true,
        createdAt: true,
        updatedAt: true,
        servicePackageItems: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            serviceId: true,
            quantityIncluded: true,
            servicePriceSnapshot: true,
            service: {
              select: {
                id: true,
                name: true,
                slug: true,
                status: true,
                basePriceAmount: true,
                baseDurationMinutes: true,
                category: { select: { id: true, name: true } },
              },
            },
          },
        },
        servicePackageBranchAvailability: {
          select: { id: true },
        },
      },
    });

    if (!pkg) {
      throw new NotFoundException('Service package not found');
    }

    const [metrics, branchMatrix, purchaseStats] = await Promise.all([
      Promise.resolve(
        this.compositionService.computePackageMetrics(
          pkg.packagePriceAmount,
          pkg.usageLimitType,
          pkg.servicePackageItems,
        ),
      ),
      this.branchAvailabilityService.getBranchAvailability(organizationId, pkg.id),
      this.prisma.sms_customerPackagePurchases.groupBy({
        by: ['status'],
        where: { organizationId, packageId: pkg.id },
        _count: { _all: true },
      }),
    ]);

    const statusCounts: Record<string, number> = {
      active: 0,
      fully_used: 0,
      expired: 0,
      cancelled: 0,
    };
    for (const s of purchaseStats) {
      statusCounts[s.status] = s._count._all;
    }

    return {
      id: pkg.id,
      organizationId: pkg.organizationId,
      name: pkg.name,
      slug: pkg.slug,
      description: pkg.description,
      packagePriceAmount: decimalToAmount(pkg.packagePriceAmount),
      validityType: pkg.validityType,
      validityDays: pkg.validityDays,
      fixedExpiryDate: pkg.fixedExpiryDate ? formatDateOnly(pkg.fixedExpiryDate) : null,
      usageLimitType: pkg.usageLimitType,
      availableEverywhere: pkg.servicePackageBranchAvailability.length === 0,
      imageUrl: pkg.imageUrl,
      status: pkg.status,
      metrics,
      purchaseSummary: statusCounts,
      items: pkg.servicePackageItems.map((item) => ({
        id: item.id,
        serviceId: item.serviceId,
        quantityIncluded: item.quantityIncluded,
        servicePriceSnapshot: decimalToAmount(item.servicePriceSnapshot),
        service: {
          id: item.service.id,
          name: item.service.name,
          slug: item.service.slug,
          status: item.service.status,
          basePriceAmount: decimalToAmount(item.service.basePriceAmount),
          baseDurationMinutes: item.service.baseDurationMinutes,
          categoryName: item.service.category?.name ?? null,
        },
      })),
      branchAvailability: branchMatrix.branches,
      mismatchWarnings: branchMatrix.mismatchWarnings,
      createdAt: pkg.createdAt,
      updatedAt: pkg.updatedAt,
    };
  }

  /**
   * Creates an organization-level service package atomically with optional initial composition & branches.
   */
  async createPackage(
    organizationId: string,
    dto: CreateServicePackageDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const validityType =
      dto.validityType ?? sms_servicePackages_validityType.days_from_purchase;
    const usageLimitType =
      dto.usageLimitType ?? sms_servicePackages_usageLimitType.fixed_count;
    const status = dto.status ?? sms_activeInactive.active;
    const availableEverywhere = dto.availableEverywhere ?? true;

    let validityDays = 90;
    let fixedExpiryDate: Date | null = null;

    const timezone = await resolveOrganizationTimezone(this.prisma, organizationId);
    const today = getOrgTodayDate(timezone);

    if (validityType === sms_servicePackages_validityType.days_from_purchase) {
      if (!dto.validityDays || dto.validityDays <= 0) {
        throw new BadRequestException({
          code: 'VALIDITY_DAYS_REQUIRED',
          message: 'validityDays is required and must be positive for days_from_purchase validity',
        });
      }
      validityDays = dto.validityDays;
    } else {
      if (!dto.fixedExpiryDate) {
        throw new BadRequestException({
          code: 'FIXED_DATE_REQUIRED',
          message: 'fixedExpiryDate is required for fixed_date validity',
        });
      }
      const parsedDate = parseDateOnly(dto.fixedExpiryDate, 'fixedExpiryDate');
      if (formatDateOnly(parsedDate) < formatDateOnly(today)) {
        throw new BadRequestException({
          code: 'FIXED_DATE_IN_PAST',
          message: 'Fixed expiration date cannot be in the past',
        });
      }
      fixedExpiryDate = parsedDate;
      validityDays = Math.max(1, daysUntilExpiry(parsedDate, today));
    }

    if (status === sms_activeInactive.active && (!dto.items || dto.items.length === 0)) {
      throw new BadRequestException({
        code: 'PACKAGE_COMPOSITION_REQUIRED',
        message: 'An active service package must include at least one service',
      });
    }

    if (!availableEverywhere && status === sms_activeInactive.active && (!dto.branchIds || dto.branchIds.length === 0)) {
      throw new BadRequestException({
        code: 'ALL_BRANCHES_DESELECTED',
        message: 'Select at least one branch or enable availableEverywhere',
      });
    }

    const priceDecimal = new Prisma.Decimal(
      paiseToDecimalString(decimalToPaise(dto.packagePriceAmount)),
    );

    const createdId = await this.prisma.$transaction(async (tx) => {
      const slug = await ensureUniquePackageSlug(
        tx,
        organizationId,
        dto.slug || dto.name,
      );

      let normalizedItems: Array<{
        serviceId: string;
        quantityIncluded: number | null;
        servicePriceSnapshot: Prisma.Decimal;
      }> = [];
      if (dto.items && dto.items.length > 0) {
        normalizedItems = await this.compositionService.validateAndNormalizeItems(
          tx,
          organizationId,
          usageLimitType,
          dto.items,
        );
      }

      const selectedSet = new Set(dto.branchIds ?? []);
      if (!availableEverywhere && selectedSet.size > 0) {
        const validBranches = await tx.sms_branches.findMany({
          where: { id: { in: Array.from(selectedSet) }, organizationId, deletedAt: null },
          select: { id: true },
        });
        if (validBranches.length !== selectedSet.size) {
          throw new NotFoundException('One or more branchIds do not belong to your organization');
        }
      }

      const pkg = await tx.sms_servicePackages.create({
        data: {
          organizationId,
          name: dto.name.trim(),
          slug,
          description: dto.description?.trim() || null,
          packagePriceAmount: priceDecimal,
          validityType,
          validityDays,
          fixedExpiryDate,
          usageLimitType,
          imageUrl: dto.imageUrl?.trim() || null,
          status,
          createdById: user.id,
        },
        select: { id: true, name: true, slug: true },
      });

      if (normalizedItems.length > 0) {
        await tx.sms_servicePackageItems.createMany({
          data: normalizedItems.map((i) => ({
            packageId: pkg.id,
            serviceId: i.serviceId,
            quantityIncluded: i.quantityIncluded,
            servicePriceSnapshot: i.servicePriceSnapshot,
          })),
        });
      }

      if (!availableEverywhere) {
        const allBranches = await tx.sms_branches.findMany({
          where: { organizationId, deletedAt: null, status: sms_branches_status.active },
          select: { id: true },
        });
        await tx.sms_servicePackageBranchAvailability.createMany({
          data: allBranches.map((b) => ({
            packageId: pkg.id,
            branchId: b.id,
            isAvailable: selectedSet.has(b.id),
          })),
        });
      }

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: pkg.id,
          action: 'PACKAGE_CREATED',
          newValue: {
            name: pkg.name,
            slug: pkg.slug,
            packagePriceAmount: priceDecimal.toString(),
            validityType,
            validityDays,
            fixedExpiryDate: fixedExpiryDate ? formatDateOnly(fixedExpiryDate) : null,
            usageLimitType,
            availableEverywhere,
            status,
            itemCount: normalizedItems.length,
          },
          ipAddress,
        },
        tx,
      );

      return pkg.id;
    });

    const detail = await this.getPackageDetail(organizationId, createdId);
    return {
      ...detail,
      warning: detail.metrics.isCatalogLowerThanPackagePrice
        ? 'Package price exceeds total individual service catalog value; customers receive no bundle discount.'
        : null,
    };
  }

  /**
   * Updates package definition while preserving all historical purchase snapshots untouched.
   */
  async updatePackage(
    organizationId: string,
    packageId: string,
    dto: UpdateServicePackageDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    let activePurchasesCount = 0;

    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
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
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Service package not found');
      }

      const existing = locked[0];

      activePurchasesCount = await tx.sms_customerPackagePurchases.count({
        where: { organizationId, packageId, status: 'active' },
      });

      const nextValidityType = dto.validityType ?? existing.validityType;
      let nextValidityDays =
        dto.validityDays !== undefined && dto.validityDays !== null
          ? dto.validityDays
          : existing.validityDays;
      let nextFixedExpiryDate =
        dto.fixedExpiryDate !== undefined
          ? dto.fixedExpiryDate
            ? parseDateOnly(dto.fixedExpiryDate, 'fixedExpiryDate')
            : null
          : existing.fixedExpiryDate;

      if (nextValidityType === sms_servicePackages_validityType.days_from_purchase) {
        if (!nextValidityDays || nextValidityDays <= 0) {
          throw new BadRequestException({
            code: 'VALIDITY_DAYS_REQUIRED',
            message: 'days_from_purchase validity requires positive validityDays',
          });
        }
        nextFixedExpiryDate = null;
      } else {
        if (!nextFixedExpiryDate) {
          throw new BadRequestException({
            code: 'FIXED_DATE_REQUIRED',
            message: 'fixed_date validity requires fixedExpiryDate',
          });
        }
        const timezone = await resolveOrganizationTimezone(tx, organizationId);
        const today = getOrgTodayDate(timezone);
        if (
          dto.fixedExpiryDate !== undefined &&
          formatDateOnly(nextFixedExpiryDate) < formatDateOnly(today)
        ) {
          throw new BadRequestException({
            code: 'FIXED_DATE_IN_PAST',
            message: 'Fixed expiration date cannot be in the past',
          });
        }
        nextValidityDays = Math.max(1, daysUntilExpiry(nextFixedExpiryDate, today));
      }

      const nextUsageLimitType = dto.usageLimitType ?? existing.usageLimitType;
      if (nextUsageLimitType !== existing.usageLimitType) {
        const existingItemsCount = await tx.sms_servicePackageItems.count({
          where: { packageId },
        });

        if (nextUsageLimitType === sms_servicePackages_usageLimitType.unlimited_within_validity) {
          await tx.sms_servicePackageItems.updateMany({
            where: { packageId },
            data: { quantityIncluded: null },
          });
        } else if (existingItemsCount > 0) {
          if (!dto.convertExistingQuantitiesToOne) {
            throw new BadRequestException({
              code: 'USAGE_MODE_REQUIRES_QUANTITIES',
              message:
                'Switching from unlimited to fixed_count requires convertExistingQuantitiesToOne=true or updating item quantities',
            });
          }
          await tx.sms_servicePackageItems.updateMany({
            where: { packageId, quantityIncluded: null },
            data: { quantityIncluded: 1 },
          });
        }
      }

      const nextStatus = dto.status ?? existing.status;

      if (nextStatus === sms_activeInactive.active) {
        const itemCount = await tx.sms_servicePackageItems.count({ where: { packageId } });
        if (itemCount === 0) {
          throw new BadRequestException({
            code: 'PACKAGE_COMPOSITION_REQUIRED',
            message: 'Cannot activate a package with zero included services',
          });
        }

        const totalBranchRules = await tx.sms_servicePackageBranchAvailability.count({
          where: { packageId },
        });
        if (totalBranchRules > 0) {
          const enabledBranchCount = await tx.sms_servicePackageBranchAvailability.count({
            where: { packageId, isAvailable: true },
          });
          if (enabledBranchCount === 0) {
            throw new BadRequestException({
              code: 'ALL_BRANCHES_DESELECTED',
              message: 'Cannot activate a branch-restricted package with zero enabled branches',
            });
          }
        }
      }

      let nextSlug = existing.slug;
      if (dto.slug !== undefined && dto.slug.trim() !== '') {
        nextSlug = await ensureUniquePackageSlug(tx, organizationId, dto.slug, packageId);
      }

      const nextPrice =
        dto.packagePriceAmount !== undefined
          ? new Prisma.Decimal(paiseToDecimalString(decimalToPaise(dto.packagePriceAmount)))
          : existing.packagePriceAmount;

      await tx.sms_servicePackages.update({
        where: { id: packageId },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : existing.name,
          slug: nextSlug,
          description:
            dto.description !== undefined
              ? dto.description?.trim() || null
              : undefined,
          packagePriceAmount: nextPrice,
          validityType: nextValidityType,
          validityDays: nextValidityDays,
          fixedExpiryDate: nextFixedExpiryDate,
          usageLimitType: nextUsageLimitType,
          imageUrl:
            dto.imageUrl !== undefined ? dto.imageUrl?.trim() || null : undefined,
          status: nextStatus,
        },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: packageId,
          action: 'PACKAGE_UPDATED',
          oldValue: {
            name: existing.name,
            slug: existing.slug,
            packagePriceAmount: existing.packagePriceAmount.toString(),
            validityType: existing.validityType,
            validityDays: existing.validityDays,
            usageLimitType: existing.usageLimitType,
            status: existing.status,
          },
          newValue: {
            name: dto.name ?? existing.name,
            slug: nextSlug,
            packagePriceAmount: nextPrice.toString(),
            validityType: nextValidityType,
            validityDays: nextValidityDays,
            fixedExpiryDate: nextFixedExpiryDate ? formatDateOnly(nextFixedExpiryDate) : null,
            usageLimitType: nextUsageLimitType,
            status: nextStatus,
          },
          ipAddress,
        },
        tx,
      );
    });

    const detail = await this.getPackageDetail(organizationId, packageId);
    const warnings: string[] = [];
    if (activePurchasesCount > 0) {
      warnings.push(
        `${activePurchasesCount} active customer purchase(s) remain locked to their original purchase snapshots; edits apply to future sales only.`,
      );
    }
    if (detail.metrics.isCatalogLowerThanPackagePrice) {
      warnings.push(
        'Package price exceeds total individual service catalog value; customers receive no bundle discount.',
      );
    }

    return {
      ...detail,
      warning: warnings.length > 0 ? warnings.join(' ') : null,
    };
  }

  /**
   * Toggles active/inactive package status while validating non-empty composition and branch availability.
   */
  async updateStatus(
    organizationId: string,
    packageId: string,
    dto: UpdatePackageStatusDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    return this.updatePackage(
      organizationId,
      packageId,
      { status: dto.status },
      user,
      ipAddress,
    );
  }

  /**
   * Uploads promotional artwork/image for a service package using StorageService.
   */
  async uploadPackageMedia(
    organizationId: string,
    packageId: string,
    file: Express.Multer.File,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    if (!file) {
      throw new BadRequestException('Image file is required');
    }

    const pkg = await this.prisma.sms_servicePackages.findFirst({
      where: { id: packageId, organizationId, deletedAt: null },
      select: { id: true, imageUrl: true },
    });

    if (!pkg) {
      throw new NotFoundException('Service package not found');
    }

    const uploaded = await this.storageService.uploadFile(
      file,
      StorageFolder.SERVICE_PACKAGES,
    );

    const imageUrl = uploaded.url || uploaded.fileUrl || `/uploads/${uploaded.key}`;

    await this.prisma.$transaction(async (tx) => {
      await tx.sms_servicePackages.update({
        where: { id: packageId },
        data: { imageUrl },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: packageId,
          action: 'PACKAGE_MEDIA_UPDATED',
          oldValue: { imageUrl: pkg.imageUrl },
          newValue: { imageUrl },
          ipAddress,
        },
        tx,
      );
    });

    return {
      packageId,
      imageUrl,
    };
  }

  /**
   * Soft-deletes a package when zero active customer purchases exist.
   */
  async softDeletePackage(
    organizationId: string,
    packageId: string,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; name: string; status: sms_activeInactive }>
      >`
        SELECT "id", "name", "status"
        FROM "sms_servicePackages"
        WHERE "id" = ${packageId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Service package not found');
      }

      const activePurchasesCount = await tx.sms_customerPackagePurchases.count({
        where: {
          organizationId,
          packageId,
          status: 'active',
        },
      });

      if (activePurchasesCount > 0) {
        throw new ConflictException({
          code: 'PACKAGE_HAS_ACTIVE_PURCHASES',
          message: `Cannot delete "${locked[0].name}" while ${activePurchasesCount} active customer purchase(s) remain unconsumed or unexpired. Deactivate the package instead.`,
        });
      }

      const now = new Date();
      await tx.sms_servicePackages.update({
        where: { id: packageId },
        data: {
          deletedAt: now,
          status: sms_activeInactive.inactive,
        },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: packageId,
          action: 'PACKAGE_SOFT_DELETED',
          oldValue: { name: locked[0].name, status: locked[0].status },
          newValue: { deletedAt: now.toISOString(), status: 'inactive' },
          ipAddress,
        },
        tx,
      );

      return { id: packageId, deleted: true };
    });
  }
}
