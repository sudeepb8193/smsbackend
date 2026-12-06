import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  sms_activeInactive,
  sms_addons_addonType,
  sms_services_status,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import {
  ADDON_INVENTORY_PORT,
  CATALOG_SEARCH_LIMIT,
} from '../constants/addon.constants';
import type { AddonInventoryPort } from '../interfaces/addon-ports.interface';
import {
  AddAddonServiceMappingsDto,
  QueryEligibleAddonsDto,
  UpdateAddonServiceMappingDto,
} from '../dto/addon-service-mapping.dto';
import { AddonAuditService } from './addon-audit.service';

@Injectable()
export class AddonServiceMappingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AddonAuditService,
    @Inject(ADDON_INVENTORY_PORT)
    private readonly inventoryPort: AddonInventoryPort,
  ) {}

  /**
   * Lists compatible services mapped to an add-on, plus universal availability flag.
   */
  async getServiceMappings(organizationId: string, addonId: string) {
    const addon = await this.prisma.sms_addons.findFirst({
      where: { id: addonId, organizationId, deletedAt: null },
      select: { id: true, name: true, status: true },
    });

    if (!addon) {
      throw new NotFoundException({
        code: 'ADDON_NOT_FOUND',
        message: 'Add-on not found in your organization',
      });
    }

    const mappings = await this.prisma.sms_addonServiceMappings.findMany({
      where: { addonId },
      orderBy: [{ isRecommended: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        addonId: true,
        serviceId: true,
        isRecommended: true,
        createdAt: true,
        service: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            basePriceAmount: true,
            baseDurationMinutes: true,
            deletedAt: true,
            category: {
              select: { id: true, name: true },
            },
          },
        },
      },
    });

    const items = mappings.map((m) => ({
      id: m.id,
      addonId: m.addonId,
      serviceId: m.serviceId,
      isRecommended: m.isRecommended,
      createdAt: m.createdAt,
      service: {
        id: m.service.id,
        name: m.service.name,
        slug: m.service.slug,
        status: m.service.status,
        basePriceAmount: Number(m.service.basePriceAmount),
        baseDurationMinutes: m.service.baseDurationMinutes,
        isDeleted: Boolean(m.service.deletedAt),
        categoryName: m.service.category?.name ?? null,
      },
    }));

    return {
      addonId: addon.id,
      addonName: addon.name,
      isUniversal: items.length === 0,
      totalMappings: items.length,
      items,
    };
  }

  /**
   * Server-side searchable catalog selector for Module 11 services eligible for mapping.
   * Excludes discontinued and soft-deleted services.
   */
  async searchCompatibleCatalogServices(
    organizationId: string,
    search?: string,
  ) {
    const q = search?.trim();
    const services = await this.prisma.sms_services.findMany({
      where: {
        organizationId,
        deletedAt: null,
        status: { not: sms_services_status.discontinued },
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { slug: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: CATALOG_SEARCH_LIMIT,
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        basePriceAmount: true,
        baseDurationMinutes: true,
        category: { select: { id: true, name: true } },
      },
    });

    return services.map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      status: s.status,
      basePriceAmount: Number(s.basePriceAmount),
      baseDurationMinutes: s.baseDurationMinutes,
      categoryName: s.category?.name ?? null,
    }));
  }

  /**
   * Adds one or more compatible service mappings for an add-on.
   */
  async addServiceMappings(
    organizationId: string,
    addonId: string,
    dto: AddAddonServiceMappingsDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const requestedIds = dto.mappings.map((m) => m.serviceId);
    if (new Set(requestedIds).size !== requestedIds.length) {
      throw new ConflictException({
        code: 'DUPLICATE_SERVICE_MAPPING',
        message: 'Duplicate serviceId entries found in request payload',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "sms_addons"
        WHERE "id" = ${addonId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException({
          code: 'ADDON_NOT_FOUND',
          message: 'Add-on not found in your organization',
        });
      }

      const services = await tx.sms_services.findMany({
        where: {
          id: { in: requestedIds },
          organizationId,
          deletedAt: null,
        },
        select: { id: true, name: true, status: true },
      });

      if (services.length !== requestedIds.length) {
        throw new NotFoundException({
          code: 'SERVICE_NOT_FOUND',
          message:
            'One or more selected services do not exist or do not belong to your organization',
        });
      }

      const discontinued = services.find(
        (s) => s.status === sms_services_status.discontinued,
      );
      if (discontinued) {
        throw new BadRequestException({
          code: 'DISCONTINUED_SERVICE_MAPPING',
          message: `Service "${discontinued.name}" is discontinued and cannot receive new add-on mappings`,
        });
      }

      const existing = await tx.sms_addonServiceMappings.findMany({
        where: { addonId, serviceId: { in: requestedIds } },
        select: { serviceId: true },
      });

      if (existing.length > 0) {
        throw new ConflictException({
          code: 'DUPLICATE_SERVICE_MAPPING',
          message:
            'One or more selected services are already mapped to this add-on',
        });
      }

      await tx.sms_addonServiceMappings.createMany({
        data: dto.mappings.map((m) => ({
          addonId,
          serviceId: m.serviceId,
          isRecommended: Boolean(m.isRecommended),
        })),
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: addonId,
          action: 'ADDON_SERVICE_MAPPINGS_ADDED',
          oldValue: null,
          newValue: { mappings: dto.mappings },
          ipAddress,
        },
        tx,
      );
    });

    return this.getServiceMappings(organizationId, addonId);
  }

  /**
   * Toggles the isRecommended flag on an existing add-on service mapping.
   */
  async updateMappingRecommended(
    organizationId: string,
    addonId: string,
    serviceId: string,
    dto: UpdateAddonServiceMappingDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const mapping = await tx.sms_addonServiceMappings.findFirst({
        where: {
          addonId,
          serviceId,
          addon: { organizationId, deletedAt: null },
        },
        select: { id: true, isRecommended: true },
      });

      if (!mapping) {
        throw new NotFoundException({
          code: 'SERVICE_MAPPING_NOT_FOUND',
          message: 'Service mapping not found for this add-on',
        });
      }

      await tx.sms_addonServiceMappings.update({
        where: { id: mapping.id },
        data: { isRecommended: dto.isRecommended },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: addonId,
          action: 'ADDON_SERVICE_MAPPING_RECOMMENDED_UPDATED',
          oldValue: { serviceId, isRecommended: mapping.isRecommended },
          newValue: { serviceId, isRecommended: dto.isRecommended },
          ipAddress,
        },
        tx,
      );
    });

    return this.getServiceMappings(organizationId, addonId);
  }

  /**
   * Removes a compatible service mapping without deleting the add-on.
   * Signals becameUniversal: true when the last mapping is removed.
   */
  async removeServiceMapping(
    organizationId: string,
    addonId: string,
    serviceId: string,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "sms_addons"
        WHERE "id" = ${addonId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException({
          code: 'ADDON_NOT_FOUND',
          message: 'Add-on not found in your organization',
        });
      }

      const existing = await tx.sms_addonServiceMappings.findFirst({
        where: { addonId, serviceId },
        select: { id: true, isRecommended: true },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'SERVICE_MAPPING_NOT_FOUND',
          message: 'Service mapping not found for this add-on',
        });
      }

      await tx.sms_addonServiceMappings.delete({
        where: { id: existing.id },
      });

      const remainingMappings = await tx.sms_addonServiceMappings.count({
        where: { addonId },
      });

      const becameUniversal = remainingMappings === 0;

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: addonId,
          action: 'ADDON_SERVICE_MAPPING_REMOVED',
          oldValue: { serviceId, isRecommended: existing.isRecommended },
          newValue: { remainingMappings, becameUniversal },
          ipAddress,
        },
        tx,
      );

      return {
        removed: true,
        addonId,
        serviceId,
        remainingMappings,
        becameUniversal,
        message: becameUniversal
          ? 'Last mapping removed. This add-on is now universally available across all services.'
          : 'Service mapping removed successfully.',
      };
    });
  }

  /**
   * AddonEligibilityService Integration Contract (Module 18 & Module 28):
   * Resolves active add-ons compatible with a base service and branch, respecting
   * universal mappings, branch availability, stock synchronization, and online booking channel.
   * Recommended add-ons are always sorted before ordinary available add-ons.
   */
  async getEligibleAddonsForService(
    organizationId: string,
    query: QueryEligibleAddonsDto,
  ) {
    const service = await this.prisma.sms_services.findFirst({
      where: {
        id: query.serviceId,
        organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        basePriceAmount: true,
        baseDurationMinutes: true,
        status: true,
      },
    });

    if (!service) {
      throw new NotFoundException({
        code: 'SERVICE_NOT_FOUND',
        message: 'Service not found in your organization',
      });
    }

    if (query.branchId) {
      const branch = await this.prisma.sms_branches.findFirst({
        where: {
          id: query.branchId,
          organizationId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!branch) {
        throw new NotFoundException({
          code: 'BRANCH_NOT_FOUND',
          message: 'Branch not found in your organization',
        });
      }
    }

    const q = query.search?.trim();

    const candidates = await this.prisma.sms_addons.findMany({
      where: {
        organizationId,
        deletedAt: null,
        status: sms_activeInactive.active,
        ...(query.channel === 'online' ? { onlineBookingEnabled: true } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { slug: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
        AND: [
          {
            OR: [
              { addonServiceMappings: { none: {} } },
              { addonServiceMappings: { some: { serviceId: query.serviceId } } },
            ],
          },
          ...(query.branchId
            ? [
                {
                  OR: [
                    { addonBranchAvailability: { none: {} } },
                    {
                      addonBranchAvailability: {
                        some: {
                          branchId: query.branchId,
                          isAvailable: true,
                        },
                      },
                    },
                  ],
                },
              ]
            : []),
        ],
      },
      select: {
        id: true,
        addonType: true,
        name: true,
        slug: true,
        description: true,
        imageUrl: true,
        priceAmount: true,
        durationMinutes: true,
        linkedProductId: true,
        onlineBookingEnabled: true,
        addonServiceMappings: {
          where: { serviceId: query.serviceId },
          select: { isRecommended: true },
        },
        addonBranchAvailability: query.branchId
          ? {
              where: { branchId: query.branchId },
              select: { isAvailable: true, autoSyncWithStock: true },
            }
          : false,
      },
      orderBy: { name: 'asc' },
    });

    const stockByProduct = new Map<
      string,
      { available: boolean; stockQuantity: number | null; isOutOfStock: boolean }
    >();

    if (query.branchId && this.inventoryPort.isAvailable()) {
      const productIds = Array.from(
        new Set(
          candidates
            .filter(
              (a) =>
                a.addonType === sms_addons_addonType.product_addon &&
                Boolean(a.linkedProductId),
            )
            .map((a) => a.linkedProductId!),
        ),
      );

      if (productIds.length > 0) {
        const stockChecks = await Promise.all(
          productIds.map((pid) =>
            this.inventoryPort.getBranchProductStock(
              organizationId,
              query.branchId!,
              pid,
            ),
          ),
        );
        for (const info of stockChecks) {
          stockByProduct.set(info.productId, info);
        }
      }
    }

    const eligibleItems = candidates
      .map((addon) => {
        const branchRule = Array.isArray(addon.addonBranchAvailability)
          ? addon.addonBranchAvailability[0]
          : undefined;
        const autoSyncWithStock =
          addon.addonType === sms_addons_addonType.product_addon &&
          Boolean(addon.linkedProductId) &&
          Boolean(branchRule?.autoSyncWithStock);

        const stockInfo = addon.linkedProductId
          ? stockByProduct.get(addon.linkedProductId)
          : undefined;

        const hiddenByStockSync = Boolean(
          autoSyncWithStock &&
            stockInfo?.available &&
            (stockInfo.stockQuantity ?? 0) <= 0,
        );

        if (hiddenByStockSync) {
          return null;
        }

        const isRecommended = Boolean(
          addon.addonServiceMappings[0]?.isRecommended,
        );
        const isUniversal = addon.addonServiceMappings.length === 0;
        const outOfStockWarning = Boolean(
          !autoSyncWithStock &&
            stockInfo?.available &&
            stockInfo.isOutOfStock,
        );

        return {
          id: addon.id,
          addonType: addon.addonType,
          name: addon.name,
          slug: addon.slug,
          description: addon.description,
          imageUrl: addon.imageUrl,
          priceAmount: Number(addon.priceAmount),
          durationMinutes: addon.durationMinutes,
          durationExtensionMinutes:
            addon.addonType === sms_addons_addonType.service_addon
              ? addon.durationMinutes ?? 0
              : 0,
          linkedProductId: addon.linkedProductId,
          onlineBookingEnabled: addon.onlineBookingEnabled,
          isRecommended,
          isUniversal,
          autoSyncWithStock,
          outOfStockWarning,
          stockQuantity: stockInfo?.available ? stockInfo.stockQuantity : null,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => {
        if (a.isRecommended !== b.isRecommended) {
          return a.isRecommended ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      });

    return {
      serviceId: service.id,
      serviceName: service.name,
      basePriceAmount: Number(service.basePriceAmount),
      baseDurationMinutes: service.baseDurationMinutes,
      branchId: query.branchId ?? null,
      items: eligibleItems,
    };
  }
}
