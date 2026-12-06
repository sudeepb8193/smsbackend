import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_addons_addonType,
  sms_branches_status,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { createPaginatedResponse } from '../../common/utils/pagination.util';
import { StorageService } from '../../shared/storage/storage.service';
import { StorageFolder } from '../../shared/storage/enums/storage-folder.enum';
import { getImageDimensions } from '../service-category/utils/image-dimension.util';
import {
  ADDON_PRODUCT_CATALOG_PORT,
  ADDON_REFERENCE_CHECK_PORT,
  CATALOG_SEARCH_LIMIT,
  DEFAULT_ADDON_PAGE_SIZE,
  MAX_ADDON_DURATION_MINUTES,
  MAX_ADDON_PAGE_SIZE,
  MAX_ADDON_PRICE_AMOUNT,
} from './constants/addon.constants';
import type {
  AddonProductCatalogPort,
  AddonReferenceCheckPort,
  CatalogProductSummary,
} from './interfaces/addon-ports.interface';
import { CreateAddonDto } from './dto/create-addon.dto';
import { UpdateAddonDto } from './dto/update-addon.dto';
import { QueryAddonDto } from './dto/query-addon.dto';
import { UpdateAddonStatusDto } from './dto/update-addon-status.dto';
import { slugifyAddonName } from './utils/addon-slug.util';
import { decimalToAmount } from './utils/addon-pricing.util';
import { AddonAuditService } from './services/addon-audit.service';
import { AddonBranchAvailabilityService } from './services/addon-branch-availability.service';

@Injectable()
export class AddonsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    private readonly auditService: AddonAuditService,
    private readonly branchAvailabilityService: AddonBranchAvailabilityService,
    @Inject(ADDON_PRODUCT_CATALOG_PORT)
    private readonly productCatalogPort: AddonProductCatalogPort,
    @Inject(ADDON_REFERENCE_CHECK_PORT)
    private readonly referenceCheckPort: AddonReferenceCheckPort,
  ) {}

  private assertValidPrice(amount: number) {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new BadRequestException({
        code: 'INVALID_PRICE',
        message: 'Price amount cannot be negative',
      });
    }
    if (amount > MAX_ADDON_PRICE_AMOUNT) {
      throw new BadRequestException({
        code: 'INVALID_PRICE',
        message: `Price amount cannot exceed ${MAX_ADDON_PRICE_AMOUNT}`,
      });
    }
  }

  private assertValidDuration(minutes: number) {
    if (!Number.isFinite(minutes) || !Number.isInteger(minutes) || minutes <= 0) {
      throw new BadRequestException({
        code: 'INVALID_DURATION',
        message: 'Duration must be a whole number of minutes greater than zero',
      });
    }
    if (minutes > MAX_ADDON_DURATION_MINUTES) {
      throw new BadRequestException({
        code: 'INVALID_DURATION',
        message: `Duration cannot exceed ${MAX_ADDON_DURATION_MINUTES} minutes`,
      });
    }
  }

  private async validateLinkedProduct(
    organizationId: string,
    linkedProductId: string,
  ): Promise<CatalogProductSummary> {
    if (!this.productCatalogPort.isAvailable()) {
      throw new ServiceUnavailableException({
        code: 'PRODUCT_CATALOG_UNAVAILABLE',
        message:
          'Module 23 Product Catalog is not yet integrated. Create this product add-on without a linked catalog product for now.',
      });
    }

    const lookup = await this.productCatalogPort.getProductById(
      organizationId,
      linkedProductId,
    );

    if (!lookup.available) {
      throw new ServiceUnavailableException({
        code: 'PRODUCT_CATALOG_UNAVAILABLE',
        message:
          lookup.reason || 'Module 23 Product Catalog is temporarily unavailable.',
      });
    }

    if (!lookup.product) {
      throw new NotFoundException({
        code: 'LINKED_PRODUCT_NOT_FOUND',
        message:
          'The selected catalog product does not exist or does not belong to your organization',
      });
    }

    if (lookup.product.status === 'discontinued') {
      throw new BadRequestException({
        code: 'DISCONTINUED_PRODUCT_LINK',
        message: `Product "${lookup.product.name}" is discontinued and cannot be linked to an add-on`,
      });
    }

    return lookup.product;
  }

  /**
   * Checks whether an add-on slug is available among active (non-deleted) records in the organization.
   */
  async checkSlugAvailability(
    organizationId: string,
    slugInput: string,
    excludeId?: string,
  ) {
    const cleanSlug = slugifyAddonName(slugInput || '');
    const existing = await this.prisma.sms_addons.findFirst({
      where: {
        organizationId,
        slug: cleanSlug,
        deletedAt: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });

    return {
      slug: cleanSlug,
      available: !existing,
    };
  }

  /**
   * Server-side searchable product catalog picker for Module 23 integration.
   */
  async searchCatalogProducts(organizationId: string, search?: string) {
    return this.productCatalogPort.searchProducts(
      organizationId,
      search || '',
      CATALOG_SEARCH_LIMIT,
    );
  }

  /**
   * Lists add-ons with backend search, type/status/channel/branch filters, and pagination.
   */
  async listAddons(
    organizationId: string,
    query: QueryAddonDto,
    user: AuthenticatedUser,
  ) {
    const scope = await this.branchAvailabilityService.getBranchScopeContext(
      user,
      'addons.view',
    );

    if (
      query.branchId &&
      !scope.isAllBranches &&
      !scope.allowedBranchIds.includes(query.branchId)
    ) {
      throw new ForbiddenException({
        code: 'BRANCH_SCOPE_DENIED',
        message: 'You do not have access to view add-ons scoped to that branch',
      });
    }

    const page = Math.max(1, Number(query.page ?? 1));
    const limit = Math.min(
      MAX_ADDON_PAGE_SIZE,
      Math.max(1, Number(query.limit ?? DEFAULT_ADDON_PAGE_SIZE)),
    );
    const skip = (page - 1) * limit;

    const where: Prisma.sms_addonsWhereInput = {
      organizationId,
      deletedAt: null,
      ...(query.addonType ? { addonType: query.addonType } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.onlineBookingEnabled !== undefined
        ? { onlineBookingEnabled: query.onlineBookingEnabled }
        : {}),
      ...(query.search?.trim()
        ? {
            OR: [
              { name: { contains: query.search.trim(), mode: 'insensitive' } },
              { slug: { contains: query.search.trim(), mode: 'insensitive' } },
              {
                description: {
                  contains: query.search.trim(),
                  mode: 'insensitive',
                },
              },
            ],
          }
        : {}),
      ...(query.branchId
        ? {
            OR: [
              { addonBranchAvailability: { none: {} } },
              {
                addonBranchAvailability: {
                  some: { branchId: query.branchId, isAvailable: true },
                },
              },
            ],
          }
        : {}),
    };

    const sortField = query.sortBy || 'createdAt';
    const sortDir = query.sortOrder === 'asc' ? 'asc' : 'desc';
    const orderBy: Prisma.sms_addonsOrderByWithRelationInput = {
      [sortField]: sortDir,
    };

    const [total, addons] = await Promise.all([
      this.prisma.sms_addons.count({ where }),
      this.prisma.sms_addons.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        select: {
          id: true,
          organizationId: true,
          addonType: true,
          name: true,
          slug: true,
          description: true,
          imageUrl: true,
          priceAmount: true,
          durationMinutes: true,
          linkedProductId: true,
          onlineBookingEnabled: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          addonCommissionDefaults: {
            select: {
              isCommissionEligible: true,
              commissionType: true,
              commissionValue: true,
            },
          },
          _count: {
            select: {
              addonServiceMappings: true,
              addonBranchAvailability: true,
            },
          },
        },
      }),
    ]);

    const linkedProductIds: string[] = Array.from(
      new Set(
        addons
          .map((a) => a.linkedProductId)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const productsMap =
      linkedProductIds.length > 0 && this.productCatalogPort.isAvailable()
        ? await this.productCatalogPort.getProductsByIds(
            organizationId,
            linkedProductIds,
          )
        : new Map<string, CatalogProductSummary>();

    const items = addons.map((addon) => {
      const linkedProduct = addon.linkedProductId
        ? productsMap.get(addon.linkedProductId) ?? null
        : null;
      const hasDiscontinuedProductWarning = Boolean(
        linkedProduct && linkedProduct.status === 'discontinued',
      );

      return {
        id: addon.id,
        addonType: addon.addonType,
        name: addon.name,
        slug: addon.slug,
        description: addon.description,
        imageUrl: addon.imageUrl,
        priceAmount: decimalToAmount(addon.priceAmount),
        durationMinutes: addon.durationMinutes,
        linkedProductId: addon.linkedProductId,
        linkedProduct,
        hasDiscontinuedProductWarning,
        onlineBookingEnabled: addon.onlineBookingEnabled,
        status: addon.status,
        isUniversalServiceMapping: addon._count.addonServiceMappings === 0,
        serviceMappingsCount: addon._count.addonServiceMappings,
        hasBranchRestrictions: addon._count.addonBranchAvailability > 0,
        branchRestrictionsCount: addon._count.addonBranchAvailability,
        commissionSummary: addon.addonCommissionDefaults
          ? {
              isCommissionEligible:
                addon.addonCommissionDefaults.isCommissionEligible,
              commissionType: addon.addonCommissionDefaults.commissionType,
              commissionValue: decimalToAmount(
                addon.addonCommissionDefaults.commissionValue,
              ),
            }
          : null,
        createdAt: addon.createdAt,
        updatedAt: addon.updatedAt,
      };
    });

    return createPaginatedResponse(items, total, page, limit);
  }

  /**
   * Retrieves full details for a single add-on within the organization.
   */
  async getAddonById(organizationId: string, addonId: string) {
    const addon = await this.prisma.sms_addons.findFirst({
      where: { id: addonId, organizationId, deletedAt: null },
      select: {
        id: true,
        organizationId: true,
        addonType: true,
        name: true,
        slug: true,
        description: true,
        imageUrl: true,
        priceAmount: true,
        durationMinutes: true,
        linkedProductId: true,
        onlineBookingEnabled: true,
        status: true,
        createdById: true,
        createdBy: { select: { id: true, displayName: true } },
        createdAt: true,
        updatedAt: true,
        addonCommissionDefaults: {
          select: {
            id: true,
            isCommissionEligible: true,
            commissionType: true,
            commissionValue: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
        },
        _count: {
          select: {
            addonServiceMappings: true,
            addonBranchAvailability: true,
          },
        },
      },
    });

    if (!addon) {
      throw new NotFoundException({
        code: 'ADDON_NOT_FOUND',
        message: 'Add-on not found in your organization',
      });
    }

    let linkedProduct: CatalogProductSummary | null = null;
    let discontinuedProductWarning: string | null = null;

    if (addon.linkedProductId && this.productCatalogPort.isAvailable()) {
      const lookup = await this.productCatalogPort.getProductById(
        organizationId,
        addon.linkedProductId,
      );
      linkedProduct = lookup.product;
      if (linkedProduct && linkedProduct.status === 'discontinued') {
        discontinuedProductWarning = `Linked catalog product "${linkedProduct.name}" has been discontinued in Product Management. Review or unlink this product mapping.`;
      } else if (!linkedProduct && lookup.available) {
        discontinuedProductWarning =
          'The linked catalog product could not be found in Product Management. Review or unlink this mapping.';
      }
    }

    return {
      id: addon.id,
      organizationId: addon.organizationId,
      addonType: addon.addonType,
      name: addon.name,
      slug: addon.slug,
      description: addon.description,
      imageUrl: addon.imageUrl,
      priceAmount: decimalToAmount(addon.priceAmount),
      durationMinutes: addon.durationMinutes,
      linkedProductId: addon.linkedProductId,
      linkedProduct,
      discontinuedProductWarning,
      productCatalogAvailable: this.productCatalogPort.isAvailable(),
      onlineBookingEnabled: addon.onlineBookingEnabled,
      status: addon.status,
      createdBy: addon.createdBy,
      isUniversalServiceMapping: addon._count.addonServiceMappings === 0,
      serviceMappingsCount: addon._count.addonServiceMappings,
      hasBranchRestrictions: addon._count.addonBranchAvailability > 0,
      branchRestrictionsCount: addon._count.addonBranchAvailability,
      commissionConfigured: Boolean(addon.addonCommissionDefaults),
      commissionDefaults: addon.addonCommissionDefaults
        ? {
            ...addon.addonCommissionDefaults,
            commissionValue: decimalToAmount(
              addon.addonCommissionDefaults.commissionValue,
            ),
          }
        : null,
      createdAt: addon.createdAt,
      updatedAt: addon.updatedAt,
    };
  }

  /**
   * Creates a new Service Add-on or Product Add-on with strict type invariants & audit logging.
   */
  async createAddon(
    organizationId: string,
    dto: CreateAddonDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    this.assertValidPrice(dto.priceAmount);

    if (dto.addonType === sms_addons_addonType.service_addon) {
      if (dto.durationMinutes === undefined || dto.durationMinutes === null) {
        throw new BadRequestException({
          code: 'DURATION_REQUIRED_FOR_SERVICE_ADDON',
          message: 'Duration in minutes is required for Service Add-ons',
        });
      }
      this.assertValidDuration(dto.durationMinutes);

      if (dto.linkedProductId) {
        throw new BadRequestException({
          code: 'LINKED_PRODUCT_FORBIDDEN_FOR_SERVICE_ADDON',
          message: 'Service Add-ons cannot be linked to a catalog product',
        });
      }
    } else if (dto.addonType === sms_addons_addonType.product_addon) {
      if (dto.durationMinutes !== undefined && dto.durationMinutes !== null) {
        throw new BadRequestException({
          code: 'DURATION_NOT_APPLICABLE_FOR_PRODUCT_ADDON',
          message: 'Duration must not be provided for Product Add-ons',
        });
      }

      if (dto.linkedProductId) {
        await this.validateLinkedProduct(organizationId, dto.linkedProductId);
      }
    }

    const finalSlug = slugifyAddonName(dto.slug || dto.name);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const slugCollision = await tx.sms_addons.findFirst({
          where: { organizationId, slug: finalSlug, deletedAt: null },
          select: { id: true },
        });

        if (slugCollision) {
          throw new ConflictException({
            code: 'SLUG_ALREADY_EXISTS',
            message: `An active add-on with slug "${finalSlug}" already exists in your organization`,
          });
        }

        const addon = await tx.sms_addons.create({
          data: {
            organizationId,
            addonType: dto.addonType,
            name: dto.name.trim(),
            slug: finalSlug,
            description: dto.description?.trim() || null,
            imageUrl: dto.imageUrl?.trim() || null,
            priceAmount: new Prisma.Decimal(dto.priceAmount.toFixed(2)),
            durationMinutes:
              dto.addonType === sms_addons_addonType.service_addon
                ? Math.round(dto.durationMinutes!)
                : null,
            linkedProductId:
              dto.addonType === sms_addons_addonType.product_addon
                ? dto.linkedProductId || null
                : null,
            onlineBookingEnabled: dto.onlineBookingEnabled ?? false,
            status: dto.status ?? sms_activeInactive.active,
            createdById: user.id || null,
          },
          select: { id: true, name: true, slug: true, addonType: true, status: true },
        });

        await this.auditService.record(
          {
            organizationId,
            performedById: user.id,
            entityId: addon.id,
            action: 'ADDON_CREATED',
            oldValue: null,
            newValue: {
              addonType: addon.addonType,
              name: addon.name,
              slug: addon.slug,
              priceAmount: dto.priceAmount,
              durationMinutes:
                dto.addonType === sms_addons_addonType.service_addon
                  ? Math.round(dto.durationMinutes!)
                  : null,
              linkedProductId: dto.linkedProductId || null,
              status: addon.status,
            },
            ipAddress,
          },
          tx,
        );

        return addon;
      });

      return this.getAddonById(organizationId, created.id);
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'SLUG_ALREADY_EXISTS',
          message: `An active add-on with slug "${finalSlug}" already exists in your organization`,
        });
      }
      throw err;
    }
  }

  /**
   * Updates an add-on while keeping addonType strictly immutable.
   */
  async updateAddon(
    organizationId: string,
    addonId: string,
    dto: UpdateAddonDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    if (dto.priceAmount !== undefined) {
      this.assertValidPrice(dto.priceAmount);
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<
          Array<{
            id: string;
            addonType: sms_addons_addonType;
            name: string;
            slug: string;
            priceAmount: Prisma.Decimal;
            durationMinutes: number | null;
            linkedProductId: string | null;
            status: sms_activeInactive;
            onlineBookingEnabled: boolean;
          }>
        >`
          SELECT "id", "addonType", "name", "slug", "priceAmount", "durationMinutes", "linkedProductId", "status", "onlineBookingEnabled"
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

        const existing = locked[0];

        if (dto.addonType !== undefined && dto.addonType !== existing.addonType) {
          throw new BadRequestException({
            code: 'ADDON_TYPE_IMMUTABLE',
            message: 'Add-on type cannot be changed after creation',
          });
        }

        if (existing.addonType === sms_addons_addonType.service_addon) {
          if (dto.linkedProductId) {
            throw new BadRequestException({
              code: 'LINKED_PRODUCT_FORBIDDEN_FOR_SERVICE_ADDON',
              message: 'Service Add-ons cannot be linked to a catalog product',
            });
          }
          if (dto.durationMinutes === null) {
            throw new BadRequestException({
              code: 'DURATION_REQUIRED_FOR_SERVICE_ADDON',
              message: 'Duration in minutes cannot be cleared for Service Add-ons',
            });
          }
          if (dto.durationMinutes !== undefined) {
            this.assertValidDuration(dto.durationMinutes);
          }
        } else {
          if (dto.durationMinutes !== undefined && dto.durationMinutes !== null) {
            throw new BadRequestException({
              code: 'DURATION_NOT_APPLICABLE_FOR_PRODUCT_ADDON',
              message: 'Duration must not be set for Product Add-ons',
            });
          }
          if (
            dto.linkedProductId &&
            dto.linkedProductId !== existing.linkedProductId
          ) {
            await this.validateLinkedProduct(organizationId, dto.linkedProductId);
          }
        }

        let nextSlug = existing.slug;
        if (dto.slug !== undefined) {
          nextSlug = slugifyAddonName(dto.slug);
          if (nextSlug !== existing.slug) {
            const collision = await tx.sms_addons.findFirst({
              where: {
                organizationId,
                slug: nextSlug,
                deletedAt: null,
                id: { not: addonId },
              },
              select: { id: true },
            });
            if (collision) {
              throw new ConflictException({
                code: 'SLUG_ALREADY_EXISTS',
                message: `An active add-on with slug "${nextSlug}" already exists in your organization`,
              });
            }
          }
        }

        // If unlinking product from a Product Add-on, reset any branch autoSyncWithStock flags
        if (
          existing.addonType === sms_addons_addonType.product_addon &&
          dto.linkedProductId === null &&
          existing.linkedProductId !== null
        ) {
          await tx.sms_addonBranchAvailability.updateMany({
            where: { addonId, autoSyncWithStock: true },
            data: { autoSyncWithStock: false },
          });
        }

        const updated = await tx.sms_addons.update({
          where: { id: addonId },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(dto.slug !== undefined ? { slug: nextSlug } : {}),
            ...(dto.description !== undefined
              ? { description: dto.description?.trim() || null }
              : {}),
            ...(dto.imageUrl !== undefined
              ? { imageUrl: dto.imageUrl?.trim() || null }
              : {}),
            ...(dto.priceAmount !== undefined
              ? { priceAmount: new Prisma.Decimal(dto.priceAmount.toFixed(2)) }
              : {}),
            ...(existing.addonType === sms_addons_addonType.service_addon &&
            dto.durationMinutes !== undefined &&
            dto.durationMinutes !== null
              ? { durationMinutes: Math.round(dto.durationMinutes) }
              : {}),
            ...(existing.addonType === sms_addons_addonType.product_addon &&
            dto.linkedProductId !== undefined
              ? { linkedProductId: dto.linkedProductId || null }
              : {}),
            ...(dto.onlineBookingEnabled !== undefined
              ? { onlineBookingEnabled: dto.onlineBookingEnabled }
              : {}),
            ...(dto.status !== undefined ? { status: dto.status } : {}),
          },
          select: {
            id: true,
            name: true,
            slug: true,
            priceAmount: true,
            durationMinutes: true,
            linkedProductId: true,
            onlineBookingEnabled: true,
            status: true,
          },
        });

        await this.auditService.record(
          {
            organizationId,
            performedById: user.id,
            entityId: addonId,
            action: 'ADDON_UPDATED',
            oldValue: {
              name: existing.name,
              slug: existing.slug,
              priceAmount: decimalToAmount(existing.priceAmount),
              durationMinutes: existing.durationMinutes,
              linkedProductId: existing.linkedProductId,
              onlineBookingEnabled: existing.onlineBookingEnabled,
              status: existing.status,
            },
            newValue: {
              name: updated.name,
              slug: updated.slug,
              priceAmount: decimalToAmount(updated.priceAmount),
              durationMinutes: updated.durationMinutes,
              linkedProductId: updated.linkedProductId,
              onlineBookingEnabled: updated.onlineBookingEnabled,
              status: updated.status,
            },
            ipAddress,
          },
          tx,
        );
      });

      return this.getAddonById(organizationId, addonId);
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'SLUG_ALREADY_EXISTS',
          message: 'An active add-on with this slug already exists in your organization',
        });
      }
      throw err;
    }
  }

  /**
   * Activates or deactivates an add-on while preserving historical transaction references.
   */
  async updateStatus(
    organizationId: string,
    addonId: string,
    dto: UpdateAddonStatusDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; status: sms_activeInactive }>
      >`
        SELECT "id", "status"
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

      const existing = locked[0];

      if (dto.status === sms_activeInactive.active) {
        const totalRestrictions = await tx.sms_addonBranchAvailability.count({
          where: { addonId },
        });
        if (totalRestrictions > 0) {
          const activeAvailable = await tx.sms_addonBranchAvailability.count({
            where: {
              addonId,
              isAvailable: true,
              branch: { deletedAt: null, status: sms_branches_status.active },
            },
          });
          if (activeAvailable === 0) {
            throw new BadRequestException({
              code: 'ALL_BRANCHES_DESELECTED',
              message:
                'Cannot activate add-on because all restricted branches are disabled. Enable at least one active branch first.',
            });
          }
        }
      }

      await tx.sms_addons.update({
        where: { id: addonId },
        data: { status: dto.status },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: addonId,
          action: 'ADDON_STATUS_CHANGED',
          oldValue: { status: existing.status },
          newValue: { status: dto.status },
          ipAddress,
        },
        tx,
      );
    });

    return this.getAddonById(organizationId, addonId);
  }

  /**
   * Uploads an image for an add-on using the shared StorageService and StorageFolder.ADDONS.
   */
  async uploadAddonImage(
    organizationId: string,
    addonId: string,
    file: Express.Multer.File | undefined,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    if (!file || !file.buffer) {
      throw new BadRequestException({
        code: 'MISSING_FILE',
        message: 'No image file provided',
      });
    }

    const dimensions = getImageDimensions(file.buffer);
    if (dimensions && (dimensions.width < 200 || dimensions.height < 200)) {
      throw new BadRequestException({
        code: 'RESOLUTION_TOO_LOW',
        message: `Add-on image must be at least 200x200px (received ${dimensions.width}x${dimensions.height}px)`,
      });
    }

    const existing = await this.prisma.sms_addons.findFirst({
      where: { id: addonId, organizationId, deletedAt: null },
      select: { id: true, imageUrl: true },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'ADDON_NOT_FOUND',
        message: 'Add-on not found in your organization',
      });
    }

    const uploaded = await this.storageService.uploadFile(
      file,
      StorageFolder.ADDONS,
    );
    const imageUrl = uploaded.url || uploaded.fileUrl;

    await this.prisma.$transaction(async (tx) => {
      await tx.sms_addons.update({
        where: { id: addonId },
        data: { imageUrl },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: addonId,
          action: 'ADDON_IMAGE_UPDATED',
          oldValue: { imageUrl: existing.imageUrl },
          newValue: { imageUrl },
          ipAddress,
        },
        tx,
      );
    });

    return this.getAddonById(organizationId, addonId);
  }

  /**
   * Soft-deletes an add-on only when zero historical appointment or invoice references exist.
   * Never physically deletes rows; blocks with 409 and suggests INACTIVE status when referenced.
   */
  async softDeleteAddon(
    organizationId: string,
    addonId: string,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; name: string; slug: string; status: sms_activeInactive }>
      >`
        SELECT "id", "name", "slug", "status"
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

      const existing = locked[0];
      const refs = await this.referenceCheckPort.checkAddonReferences(
        organizationId,
        addonId,
      );

      if (refs.hasReferences) {
        throw new ConflictException({
          code: 'CANNOT_DELETE_REFERENCED_ADDON',
          message:
            'This add-on cannot be deleted because historical appointments or invoice line items reference it. Set its status to INACTIVE instead to hide it from new bookings while preserving records.',
          suggestedAction: 'INACTIVE',
          references: {
            appointmentReferenceCount: refs.appointmentReferenceCount,
            invoiceReferenceCount: refs.invoiceReferenceCount,
          },
        });
      }

      const deletedAt = new Date();
      await tx.sms_addons.update({
        where: { id: addonId },
        data: {
          deletedAt,
          status: sms_activeInactive.inactive,
        },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: addonId,
          action: 'ADDON_SOFT_DELETED',
          oldValue: {
            name: existing.name,
            slug: existing.slug,
            status: existing.status,
          },
          newValue: {
            deletedAt: deletedAt.toISOString(),
            status: sms_activeInactive.inactive,
          },
          ipAddress,
        },
        tx,
      );

      return {
        deleted: true,
        id: addonId,
        message: `Add-on "${existing.name}" was deleted successfully.`,
      };
    });
  }
}
