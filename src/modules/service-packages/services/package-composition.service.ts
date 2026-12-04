import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_servicePackages_usageLimitType,
  sms_services_status,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import {
  AddPackageItemDto,
  ReplacePackageCompositionDto,
  UpdatePackageItemDto,
} from '../dto/package-management.dto';
import { PackageCompositionItemDto } from '../dto/create-package.dto';
import { decimalToAmount, decimalToPaise, paiseToAmount } from '../utils/package-pricing.util';
import { PackageAuditService } from './package-audit.service';

export interface PackageCompositionMetrics {
  catalogValueAmount: number;
  packagePriceAmount: number;
  savingsAmount: number;
  savingsPercentage: number;
  isCatalogLowerThanPackagePrice: boolean;
  estimatedTotalDurationMinutes: number;
  totalSessionsIncluded: number | null;
}

@Injectable()
export class PackageCompositionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: PackageAuditService,
  ) {}

  /**
   * Computes live catalog value, savings badge metrics, and estimated total duration in exact integer paise.
   */
  computePackageMetrics(
    packagePriceAmount: Prisma.Decimal | string | number,
    usageLimitType: sms_servicePackages_usageLimitType,
    items: Array<{
      quantityIncluded: number | null;
      service: {
        basePriceAmount: Prisma.Decimal | string | number;
        baseDurationMinutes: number;
      };
    }>,
  ): PackageCompositionMetrics {
    const pkgPaise = decimalToPaise(packagePriceAmount);
    let catalogPaise = 0n;
    let totalDuration = 0;
    let totalSessions = 0;

    for (const item of items) {
      const unitPaise = decimalToPaise(item.service.basePriceAmount);
      const qty =
        usageLimitType === sms_servicePackages_usageLimitType.fixed_count
          ? Math.max(0, item.quantityIncluded ?? 0)
          : 1;
      catalogPaise += unitPaise * BigInt(qty);
      totalDuration += item.service.baseDurationMinutes * qty;
      if (usageLimitType === sms_servicePackages_usageLimitType.fixed_count) {
        totalSessions += qty;
      }
    }

    const savingsPaise = catalogPaise - pkgPaise;
    const savingsPercentage =
      catalogPaise > 0n
        ? Number(((Number(savingsPaise) * 100) / Number(catalogPaise)).toFixed(2))
        : 0;

    return {
      catalogValueAmount: paiseToAmount(catalogPaise),
      packagePriceAmount: paiseToAmount(pkgPaise),
      savingsAmount: paiseToAmount(savingsPaise),
      savingsPercentage,
      isCatalogLowerThanPackagePrice: catalogPaise > 0n && pkgPaise > catalogPaise,
      estimatedTotalDurationMinutes: totalDuration,
      totalSessionsIncluded:
        usageLimitType === sms_servicePackages_usageLimitType.fixed_count ? totalSessions : null,
    };
  }

  /**
   * Validates composition items against usageLimitType and verifies every service belongs to the tenant org.
   */
  async validateAndNormalizeItems(
    tx: Prisma.TransactionClient,
    organizationId: string,
    usageLimitType: sms_servicePackages_usageLimitType,
    items: PackageCompositionItemDto[],
  ): Promise<
    Array<{
      serviceId: string;
      quantityIncluded: number | null;
      serviceName: string;
      servicePriceSnapshot: Prisma.Decimal;
    }>
  > {
    if (!items || items.length === 0) {
      throw new BadRequestException({
        code: 'PACKAGE_COMPOSITION_EMPTY',
        message: 'A package must include at least one active service',
      });
    }

    const seenServiceIds = new Set<string>();
    for (const item of items) {
      if (seenServiceIds.has(item.serviceId)) {
        throw new BadRequestException({
          code: 'DUPLICATE_PACKAGE_SERVICE',
          message: `Duplicate service ${item.serviceId} in package composition; adjust quantity instead`,
        });
      }
      seenServiceIds.add(item.serviceId);
    }

    const serviceIds = Array.from(seenServiceIds);
    const services = await tx.sms_services.findMany({
      where: {
        id: { in: serviceIds },
        organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        status: true,
        basePriceAmount: true,
        baseDurationMinutes: true,
      },
    });

    const serviceMap = new Map(services.map((s) => [s.id, s]));

    return items.map((item) => {
      const svc = serviceMap.get(item.serviceId);
      if (!svc) {
        throw new NotFoundException({
          code: 'SERVICE_NOT_FOUND',
          message: `Service ${item.serviceId} was not found in your organization`,
        });
      }
      if (svc.status === sms_services_status.discontinued) {
        throw new BadRequestException({
          code: 'SERVICE_DISCONTINUED',
          message: `Discontinued service "${svc.name}" cannot be added to a package`,
        });
      }

      if (usageLimitType === sms_servicePackages_usageLimitType.fixed_count) {
        if (item.quantityIncluded === null || item.quantityIncluded === undefined || item.quantityIncluded <= 0) {
          throw new BadRequestException({
            code: 'INVALID_FIXED_QUANTITY',
            message: `Fixed-count package service "${svc.name}" requires quantityIncluded >= 1`,
          });
        }
        return {
          serviceId: svc.id,
          quantityIncluded: item.quantityIncluded,
          serviceName: svc.name,
          servicePriceSnapshot: svc.basePriceAmount,
        };
      }

      if (item.quantityIncluded !== null && item.quantityIncluded !== undefined) {
        throw new BadRequestException({
          code: 'UNLIMITED_PACKAGE_QUANTITY_MUST_BE_NULL',
          message: `Unlimited packages must store null quantityIncluded for "${svc.name}"`,
        });
      }

      return {
        serviceId: svc.id,
        quantityIncluded: null,
        serviceName: svc.name,
        servicePriceSnapshot: svc.basePriceAmount,
      };
    });
  }

  /**
   * Lists package composition items alongside live service pricing and computed savings.
   */
  async getComposition(organizationId: string, packageId: string) {
    const pkg = await this.prisma.sms_servicePackages.findFirst({
      where: { id: packageId, organizationId, deletedAt: null },
      select: {
        id: true,
        name: true,
        packagePriceAmount: true,
        usageLimitType: true,
        status: true,
        servicePackageItems: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            serviceId: true,
            quantityIncluded: true,
            servicePriceSnapshot: true,
            createdAt: true,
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
      },
    });

    if (!pkg) {
      throw new NotFoundException('Service package not found');
    }

    const metrics = this.computePackageMetrics(
      pkg.packagePriceAmount,
      pkg.usageLimitType,
      pkg.servicePackageItems,
    );

    return {
      packageId: pkg.id,
      packageName: pkg.name,
      usageLimitType: pkg.usageLimitType,
      status: pkg.status,
      metrics,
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
    };
  }

  /**
   * Replaces full service composition inside a locked transaction (affects future purchases only).
   */
  async replaceComposition(
    organizationId: string,
    packageId: string,
    dto: ReplacePackageCompositionDto,
    performedById: string,
    ipAddress?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; usageLimitType: sms_servicePackages_usageLimitType; name: string }>
      >`
        SELECT "id", "usageLimitType", "name"
        FROM "sms_servicePackages"
        WHERE "id" = ${packageId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Service package not found');
      }

      const pkg = locked[0];
      const normalized = await this.validateAndNormalizeItems(
        tx,
        organizationId,
        pkg.usageLimitType,
        dto.items,
      );

      const previousItems = await tx.sms_servicePackageItems.findMany({
        where: { packageId },
        select: { serviceId: true, quantityIncluded: true },
      });

      await tx.sms_servicePackageItems.deleteMany({ where: { packageId } });
      await tx.sms_servicePackageItems.createMany({
        data: normalized.map((n) => ({
          packageId,
          serviceId: n.serviceId,
          quantityIncluded: n.quantityIncluded,
          servicePriceSnapshot: n.servicePriceSnapshot,
        })),
      });

      await this.auditService.record(
        {
          organizationId,
          performedById,
          entityId: packageId,
          action: 'PACKAGE_COMPOSITION_REPLACED',
          oldValue: { items: previousItems },
          newValue: {
            items: normalized.map((n) => ({
              serviceId: n.serviceId,
              quantityIncluded: n.quantityIncluded,
              servicePriceSnapshot: n.servicePriceSnapshot.toString(),
            })),
          },
          ipAddress,
        },
        tx,
      );
    });

    return this.getComposition(organizationId, packageId);
  }

  /**
   * Adds a single service to package composition.
   */
  async addItem(
    organizationId: string,
    packageId: string,
    dto: AddPackageItemDto,
    performedById: string,
    ipAddress?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; usageLimitType: sms_servicePackages_usageLimitType }>
      >`
        SELECT "id", "usageLimitType"
        FROM "sms_servicePackages"
        WHERE "id" = ${packageId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Service package not found');
      }

      const existing = await tx.sms_servicePackageItems.findFirst({
        where: { packageId, serviceId: dto.serviceId },
        select: { id: true },
      });

      if (existing) {
        throw new ConflictException({
          code: 'PACKAGE_ITEM_EXISTS',
          message: 'Service is already included in this package; update its quantity instead',
        });
      }

      const [normalized] = await this.validateAndNormalizeItems(
        tx,
        organizationId,
        locked[0].usageLimitType,
        [dto],
      );

      const created = await tx.sms_servicePackageItems.create({
        data: {
          packageId,
          serviceId: normalized.serviceId,
          quantityIncluded: normalized.quantityIncluded,
          servicePriceSnapshot: normalized.servicePriceSnapshot,
        },
        select: { id: true, serviceId: true, quantityIncluded: true },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById,
          entityId: packageId,
          action: 'PACKAGE_ITEM_ADDED',
          newValue: created,
          ipAddress,
        },
        tx,
      );
    });

    return this.getComposition(organizationId, packageId);
  }

  /**
   * Updates quantityIncluded on an existing package item.
   */
  async updateItem(
    organizationId: string,
    packageId: string,
    itemId: string,
    dto: UpdatePackageItemDto,
    performedById: string,
    ipAddress?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; usageLimitType: sms_servicePackages_usageLimitType }>
      >`
        SELECT "id", "usageLimitType"
        FROM "sms_servicePackages"
        WHERE "id" = ${packageId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Service package not found');
      }

      const item = await tx.sms_servicePackageItems.findFirst({
        where: { id: itemId, packageId },
        select: { id: true, serviceId: true, quantityIncluded: true },
      });

      if (!item) {
        throw new NotFoundException('Package composition item not found');
      }

      const mode = locked[0].usageLimitType;
      if (mode === sms_servicePackages_usageLimitType.fixed_count) {
        if (dto.quantityIncluded === null || dto.quantityIncluded === undefined || dto.quantityIncluded <= 0) {
          throw new BadRequestException({
            code: 'INVALID_FIXED_QUANTITY',
            message: 'Fixed-count package items require positive quantityIncluded',
          });
        }
      } else if (dto.quantityIncluded !== null && dto.quantityIncluded !== undefined) {
        throw new BadRequestException({
          code: 'UNLIMITED_PACKAGE_QUANTITY_MUST_BE_NULL',
          message: 'Unlimited packages must keep quantityIncluded as null',
        });
      }

      const nextQty =
        mode === sms_servicePackages_usageLimitType.unlimited_within_validity
          ? null
          : dto.quantityIncluded!;

      await tx.sms_servicePackageItems.update({
        where: { id: item.id },
        data: { quantityIncluded: nextQty },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById,
          entityId: packageId,
          action: 'PACKAGE_ITEM_UPDATED',
          oldValue: { itemId: item.id, quantityIncluded: item.quantityIncluded },
          newValue: { itemId: item.id, quantityIncluded: nextQty },
          ipAddress,
        },
        tx,
      );
    });

    return this.getComposition(organizationId, packageId);
  }

  /**
   * Removes an item from package composition while ensuring active packages keep >= 1 item.
   */
  async removeItem(
    organizationId: string,
    packageId: string,
    itemId: string,
    performedById: string,
    ipAddress?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; status: sms_activeInactive }>
      >`
        SELECT "id", "status"
        FROM "sms_servicePackages"
        WHERE "id" = ${packageId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Service package not found');
      }

      const items = await tx.sms_servicePackageItems.findMany({
        where: { packageId },
        select: { id: true, serviceId: true, quantityIncluded: true },
      });

      const target = items.find((i) => i.id === itemId);
      if (!target) {
        throw new NotFoundException('Package composition item not found');
      }

      if (items.length <= 1 && locked[0].status === sms_activeInactive.active) {
        throw new BadRequestException({
          code: 'PACKAGE_MIN_ONE_SERVICE',
          message: 'An active service package must contain at least one service',
        });
      }

      await tx.sms_servicePackageItems.delete({ where: { id: target.id } });

      await this.auditService.record(
        {
          organizationId,
          performedById,
          entityId: packageId,
          action: 'PACKAGE_ITEM_REMOVED',
          oldValue: {
            itemId: target.id,
            serviceId: target.serviceId,
            quantityIncluded: target.quantityIncluded,
          },
          ipAddress,
        },
        tx,
      );
    });

    return this.getComposition(organizationId, packageId);
  }
}
