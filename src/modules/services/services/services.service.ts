import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { StorageService } from '../../../shared/storage/storage.service';
import { StorageFolder } from '../../../shared/storage/enums/storage-folder.enum';
import { getImageDimensions } from '../../service-category/utils/image-dimension.util';
import { slugify } from '../utils/slug.util';
import { CreateServiceDto } from '../dto/create-service.dto';
import { UpdateServiceDto } from '../dto/update-service.dto';
import { QueryServiceDto } from '../dto/query-service.dto';
import { QuickEditPriceDto } from '../dto/quick-edit-price.dto';
import { QuickEditStatusDto } from '../dto/quick-edit-status.dto';
import {
  CreateBranchPricingDto,
  UpdateBranchPricingDto,
  BulkPriceAdjustmentDto,
} from '../dto/branch-pricing.dto';
import {
  UploadServiceMediaDto,
  UpdateServiceMediaDto,
  ReorderGalleryDto,
} from '../dto/service-media.dto';
import { UpdateBranchAvailabilityDto } from '../dto/branch-availability.dto';
import { UpdateCommissionDefaultsDto } from '../dto/commission-defaults.dto';
import {
  AddRequiredProductDto,
  UpdateRequiredProductDto,
} from '../dto/required-products.dto';
import {
  AddRequiredResourceDto,
  UpdateRequiredResourceDto,
} from '../dto/required-resources.dto';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import {
  sms_services_status,
  sms_serviceMedia_mediaType,
  sms_commission_type,
  sms_serviceRequiredResources_requirementLevel,
  Prisma,
} from '@prisma/client';

@Injectable()
export class ServicesService {
  private static readonly MAX_PRICE_AMOUNT = 99999999.99; // Matches DECIMAL(10, 2)
  private static readonly MAX_DURATION_MINUTES = 1440; // 24 hours (within SMALLINT)
  private static readonly MAX_PRODUCT_QTY = 999999.99; // Matches DECIMAL(8, 2)
  private static readonly MAX_RESOURCE_QTY = 1000; // Within SMALLINT

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  private assertValidPrice(amount: number, label = 'Price') {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException(`${label} must be greater than zero.`);
    }
    if (amount > ServicesService.MAX_PRICE_AMOUNT) {
      throw new BadRequestException(`${label} cannot exceed 99,999,999.99.`);
    }
  }

  private assertValidDuration(minutes: number, label = 'Duration') {
    if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isInteger(minutes)) {
      throw new BadRequestException(`${label} must be a whole number greater than zero.`);
    }
    if (minutes > ServicesService.MAX_DURATION_MINUTES) {
      throw new BadRequestException(`${label} cannot exceed 1,440 minutes (24 hours).`);
    }
  }

  // ---------------------------------------------------------------------------
  // TASK 11.1 — CORE SERVICE DEFINITION
  // ---------------------------------------------------------------------------

  /**
   * 1. Check slug availability within organization
   */
  async checkSlugAvailability(
    organizationId: string,
    slug: string,
    excludeId?: string,
  ): Promise<{ available: boolean; slug: string }> {
    const cleanSlug = slugify(slug);
    const existing = await this.prisma.sms_services.findFirst({
      where: {
        organizationId,
        slug: cleanSlug,
        deletedAt: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });

    return {
      available: !existing,
      slug: cleanSlug,
    };
  }

  /**
   * 2. Create a new service
   */
  async createService(
    organizationId: string,
    dto: CreateServiceDto,
    user: AuthenticatedUser,
  ) {
    // A. Validate Category
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: {
        id: dto.categoryId,
        organizationId,
        deletedAt: null,
      },
    });

    if (!category) {
      throw new BadRequestException({
        code: 'INVALID_CATEGORY',
        message: 'The selected category does not exist or does not belong to your organization.',
      });
    }

    if (category.status !== 'active') {
      throw new BadRequestException({
        code: 'CATEGORY_INACTIVE',
        message: `Category "${category.name}" is inactive and cannot accept new services.`,
      });
    }

    // B. Validate Numeric Limits
    this.assertValidPrice(dto.basePriceAmount, 'Base price');
    this.assertValidDuration(dto.baseDurationMinutes, 'Base duration');
    if (
      dto.defaultDiscountPercentage !== undefined &&
      (dto.defaultDiscountPercentage < 0 || dto.defaultDiscountPercentage > 100)
    ) {
      throw new BadRequestException('Default discount percentage must be between 0 and 100.');
    }
    if (
      dto.taxRateOverridePercentage !== undefined &&
      dto.taxRateOverridePercentage !== null &&
      (dto.taxRateOverridePercentage < 0 || dto.taxRateOverridePercentage > 100)
    ) {
      throw new BadRequestException('Tax rate override must be between 0 and 100.');
    }

    // C. Resolve and check slug
    const finalSlug = slugify(dto.slug || dto.name);
    const existingSlug = await this.prisma.sms_services.findFirst({
      where: {
        organizationId,
        slug: finalSlug,
        deletedAt: null,
      },
    });

    if (existingSlug) {
      throw new ConflictException({
        code: 'SLUG_ALREADY_EXISTS',
        message: `A service with the slug "${finalSlug}" already exists in your organization.`,
      });
    }

    // D. Persist Service
    const service = await this.prisma.sms_services.create({
      data: {
        organizationId,
        categoryId: dto.categoryId,
        name: dto.name.trim(),
        slug: finalSlug,
        description: dto.description?.trim() || null,
        basePriceAmount: new Prisma.Decimal(dto.basePriceAmount),
        baseDurationMinutes: Math.round(dto.baseDurationMinutes),
        isTaxInclusive: dto.isTaxInclusive ?? false,
        taxRateOverridePercentage:
          dto.taxRateOverridePercentage !== undefined && dto.taxRateOverridePercentage !== null
            ? new Prisma.Decimal(dto.taxRateOverridePercentage)
            : null,
        defaultDiscountPercentage:
          dto.defaultDiscountPercentage !== undefined
            ? new Prisma.Decimal(dto.defaultDiscountPercentage)
            : new Prisma.Decimal(0),
        onlineBookingEnabled: dto.onlineBookingEnabled ?? true,
        status: dto.status || sms_services_status.active,
        createdById: user.id || null,
      },
      include: {
        category: {
          select: { id: true, name: true, slug: true, status: true },
        },
      },
    });

    // E. Audit Log
    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_CREATE',
      null,
      { id: service.id, name: service.name, slug: service.slug, status: service.status },
    );

    return service;
  }

  /**
   * 3. Paginated, Searchable, Filterable Service List
   */
  async listServices(organizationId: string, query: QueryServiceDto) {
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 10)));
    const skip = (page - 1) * limit;

    const where: Prisma.sms_servicesWhereInput = {
      organizationId,
      deletedAt: null,
    };

    const andConditions: Prisma.sms_servicesWhereInput[] = [];

    if (query.search?.trim()) {
      const s = query.search.trim();
      andConditions.push({
        OR: [
          { name: { contains: s, mode: 'insensitive' } },
          { slug: { contains: s, mode: 'insensitive' } },
          { description: { contains: s, mode: 'insensitive' } },
        ],
      });
    }

    if (query.categoryId) {
      where.categoryId = query.categoryId;
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.onlineBookingEnabled !== undefined) {
      where.onlineBookingEnabled = query.onlineBookingEnabled;
    }

    // Branch availability filtering:
    // If a branchId is specified, only include services that are either available everywhere
    // (no explicit restriction records in sms_serviceBranchAvailability) OR explicitly enabled for this branch.
    if (query.branchId) {
      andConditions.push({
        OR: [
          // No explicit branch restrictions exist for this service
          { serviceBranchAvailability: { none: {} } },
          // Or explicit restriction exists allowing this branch
          { serviceBranchAvailability: { some: { branchId: query.branchId, isAvailable: true } } },
        ],
      });
    }

    if (andConditions.length > 0) {
      where.AND = andConditions;
    }

    const orderBy: Prisma.sms_servicesOrderByWithRelationInput = {};
    const sortField = query.sortBy || 'createdAt';
    const sortDir = query.sortOrder === 'asc' ? 'asc' : 'desc';

    if (sortField === 'name') orderBy.name = sortDir;
    else if (sortField === 'basePriceAmount') orderBy.basePriceAmount = sortDir;
    else if (sortField === 'baseDurationMinutes') orderBy.baseDurationMinutes = sortDir;
    else if (sortField === 'updatedAt') orderBy.updatedAt = sortDir;
    else orderBy.createdAt = sortDir;

    const [total, items] = await Promise.all([
      this.prisma.sms_services.count({ where }),
      this.prisma.sms_services.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: {
          id: true,
          name: true,
          slug: true,
          description: true,
          basePriceAmount: true,
          baseDurationMinutes: true,
          isTaxInclusive: true,
          taxRateOverridePercentage: true,
          defaultDiscountPercentage: true,
          onlineBookingEnabled: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          category: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              serviceCategoryMedia: {
                where: { mediaType: 'thumbnail' },
                take: 1,
                select: { mediaUrl: true },
              },
            },
          },
          serviceMedia: {
            where: { mediaType: 'thumbnail' },
            take: 1,
            select: { id: true, mediaUrl: true, altText: true },
          },
          serviceBranchPricing: query.branchId
            ? {
                where: {
                  branchId: query.branchId,
                  effectiveFrom: { lte: new Date() },
                  OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }],
                },
                orderBy: { effectiveFrom: 'desc' },
                take: 1,
                select: {
                  id: true,
                  priceAmount: true,
                  durationOverrideMinutes: true,
                },
              }
            : false,
          _count: {
            select: {
              serviceBranchPricing: true,
              serviceBranchAvailability: true,
              staffServices: true,
              serviceRequiredProducts: true,
              serviceRequiredResources: true,
            },
          },
        },
      }),
    ]);

    // Enhance each item with media fallback info and branch pricing flags
    const enhancedItems = items.map((svc) => {
      const directThumb = svc.serviceMedia[0]?.mediaUrl || null;
      const categoryThumb = svc.category?.serviceCategoryMedia[0]?.mediaUrl || null;
      const effectiveThumbnail = directThumb || categoryThumb || null;

      const branchOverride = (svc as any).serviceBranchPricing?.[0];
      const effectiveBranchPrice = branchOverride
        ? Number(branchOverride.priceAmount)
        : Number(svc.basePriceAmount);
      const effectiveBranchDuration =
        branchOverride?.durationOverrideMinutes || svc.baseDurationMinutes;
      const isBranchOverrideApplied = Boolean(branchOverride);

      return {
        ...svc,
        effectiveThumbnail,
        hasBranchPricing: svc._count.serviceBranchPricing > 0,
        hasBranchRestrictions: svc._count.serviceBranchAvailability > 0,
        effectiveBranchPrice,
        effectiveBranchDuration,
        isBranchOverrideApplied,
      };
    });

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      items: enhancedItems,
      pagination: {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    };
  }

  /**
   * 4. Retrieve single service with full relational details
   */
  async getServiceById(id: string, organizationId: string, branchId?: string) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id, organizationId, deletedAt: null },
      include: {
        category: {
          include: {
            serviceCategoryMedia: {
              where: { mediaType: 'thumbnail' },
              take: 1,
            },
          },
        },
        serviceMedia: {
          orderBy: [{ mediaType: 'asc' }, { displayOrder: 'asc' }],
        },
        serviceBranchPricing: {
          include: {
            branch: { select: { id: true, name: true, code: true, status: true } },
          },
          orderBy: [{ effectiveFrom: 'desc' }],
        },
        serviceBranchAvailability: {
          include: {
            branch: { select: { id: true, name: true, code: true, status: true } },
          },
        },
        serviceCommissionDefaults: true,
        serviceRequiredProducts: true,
        serviceRequiredResources: {
          include: {
            resourceType: { select: { id: true, name: true, category: true, status: true } },
          },
        },
        _count: {
          select: {
            staffServices: true,
          },
        },
      },
    });

    if (!service) {
      throw new NotFoundException('Service not found in this organization.');
    }

    // Media fallback resolution
    const directThumb = service.serviceMedia.find((m) => m.mediaType === 'thumbnail')?.mediaUrl || null;
    const catThumb = service.category?.serviceCategoryMedia[0]?.mediaUrl || null;
    const effectiveThumbnail = directThumb || catThumb || null;

    let resolvedBranchPrice: {
      priceAmount: number;
      durationMinutes: number;
      isOverrideApplied: boolean;
      branchId: string;
      branchName?: string;
    } | null = null;

    if (branchId) {
      const now = new Date();
      const activeOverride = service.serviceBranchPricing.find(
        (p) =>
          p.branchId === branchId &&
          new Date(p.effectiveFrom) <= now &&
          (!p.effectiveTo || new Date(p.effectiveTo) >= now),
      );
      if (activeOverride) {
        resolvedBranchPrice = {
          priceAmount: Number(activeOverride.priceAmount),
          durationMinutes: activeOverride.durationOverrideMinutes || service.baseDurationMinutes,
          isOverrideApplied: true,
          branchId,
          branchName: activeOverride.branch?.name,
        };
      } else {
        const branchObj = service.serviceBranchAvailability.find((a) => a.branchId === branchId)?.branch;
        resolvedBranchPrice = {
          priceAmount: Number(service.basePriceAmount),
          durationMinutes: service.baseDurationMinutes,
          isOverrideApplied: false,
          branchId,
          branchName: branchObj?.name,
        };
      }
    }

    return {
      ...service,
      effectiveThumbnail,
      hasBranchRestrictions: service.serviceBranchAvailability.length > 0,
      resolvedBranchPrice,
    };
  }

  /**
   * 5. Update service configuration
   */
  async updateService(
    id: string,
    organizationId: string,
    dto: UpdateServiceDto,
    user: AuthenticatedUser,
  ) {
    const existing = await this.prisma.sms_services.findFirst({
      where: { id, organizationId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Service not found in this organization.');
    }

    // Validate Category if changing
    if (dto.categoryId && dto.categoryId !== existing.categoryId) {
      const cat = await this.prisma.sms_serviceCategories.findFirst({
        where: { id: dto.categoryId, organizationId, deletedAt: null },
      });
      if (!cat) throw new BadRequestException('Selected category does not exist.');
      if (cat.status !== 'active') {
        throw new BadRequestException(`Category "${cat.name}" is inactive.`);
      }
    }

    // Validate Slug uniqueness if changing
    let finalSlug = existing.slug;
    if (dto.slug && dto.slug !== existing.slug) {
      finalSlug = slugify(dto.slug);
      const slugCollision = await this.prisma.sms_services.findFirst({
        where: {
          organizationId,
          slug: finalSlug,
          id: { not: id },
          deletedAt: null,
        },
      });
      if (slugCollision) {
        throw new ConflictException(`Slug "${finalSlug}" is already in use by another service.`);
      }
    } else if (dto.name && !dto.slug && dto.name !== existing.name) {
      // Optional: keep existing slug unless explicit slug is provided, to avoid breaking URLs
    }

    // Validate numeric values
    if (dto.basePriceAmount !== undefined) {
      this.assertValidPrice(dto.basePriceAmount, 'Base price');
    }
    if (dto.baseDurationMinutes !== undefined) {
      this.assertValidDuration(dto.baseDurationMinutes, 'Base duration');
    }
    if (
      dto.defaultDiscountPercentage !== undefined &&
      (dto.defaultDiscountPercentage < 0 || dto.defaultDiscountPercentage > 100)
    ) {
      throw new BadRequestException('Default discount percentage must be between 0 and 100.');
    }
    if (
      dto.taxRateOverridePercentage !== undefined &&
      dto.taxRateOverridePercentage !== null &&
      (dto.taxRateOverridePercentage < 0 || dto.taxRateOverridePercentage > 100)
    ) {
      throw new BadRequestException('Tax rate override must be between 0 and 100.');
    }

    const updated = await this.prisma.sms_services.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.slug !== undefined ? { slug: finalSlug } : {}),
        ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId } : {}),
        ...(dto.description !== undefined ? { description: dto.description?.trim() || null } : {}),
        ...(dto.basePriceAmount !== undefined ? { basePriceAmount: new Prisma.Decimal(dto.basePriceAmount) } : {}),
        ...(dto.baseDurationMinutes !== undefined ? { baseDurationMinutes: Math.round(dto.baseDurationMinutes) } : {}),
        ...(dto.isTaxInclusive !== undefined ? { isTaxInclusive: dto.isTaxInclusive } : {}),
        ...(dto.taxRateOverridePercentage !== undefined
          ? {
              taxRateOverridePercentage:
                dto.taxRateOverridePercentage !== null
                  ? new Prisma.Decimal(dto.taxRateOverridePercentage)
                  : null,
            }
          : {}),
        ...(dto.defaultDiscountPercentage !== undefined
          ? { defaultDiscountPercentage: new Prisma.Decimal(dto.defaultDiscountPercentage) }
          : {}),
        ...(dto.onlineBookingEnabled !== undefined ? { onlineBookingEnabled: dto.onlineBookingEnabled } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
      include: {
        category: { select: { id: true, name: true, slug: true } },
      },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_UPDATE',
      { name: existing.name, status: existing.status, price: existing.basePriceAmount },
      { name: updated.name, status: updated.status, price: updated.basePriceAmount },
    );

    return updated;
  }

  /**
   * 6. Quick Edit Price
   */
  async quickEditPrice(
    id: string,
    organizationId: string,
    dto: QuickEditPriceDto,
    user: AuthenticatedUser,
  ) {
    this.assertValidPrice(dto.basePriceAmount, 'Base price');

    const existing = await this.prisma.sms_services.findFirst({
      where: { id, organizationId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Service not found.');

    const updated = await this.prisma.sms_services.update({
      where: { id },
      data: { basePriceAmount: new Prisma.Decimal(dto.basePriceAmount) },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_PRICE_QUICK_EDIT',
      { basePriceAmount: existing.basePriceAmount },
      { basePriceAmount: updated.basePriceAmount },
    );

    return updated;
  }

  /**
   * 7. Quick Edit Status
   */
  async quickEditStatus(
    id: string,
    organizationId: string,
    dto: QuickEditStatusDto,
    user: AuthenticatedUser,
  ) {
    const existing = await this.prisma.sms_services.findFirst({
      where: { id, organizationId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Service not found.');

    const updated = await this.prisma.sms_services.update({
      where: { id },
      data: { status: dto.status },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_STATUS_QUICK_EDIT',
      { status: existing.status },
      { status: updated.status },
    );

    return updated;
  }

  /**
   * 8. Delete / Soft-Delete Service with Dependency Safeguards
   */
  async deleteService(id: string, organizationId: string, user: AuthenticatedUser) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id, organizationId, deletedAt: null },
      include: {
        _count: {
          select: {
            staffServices: true,
            customerPackageUsageLogs: true,
            servicePackageItems: true,
            addonServiceMappings: true,
          },
        },
      },
    });

    if (!service) throw new NotFoundException('Service not found.');

    // PRD Hard Block: Attempt to delete a service with existing appointments, packages or invoices -> hard blocked.
    // Discontinued status is offered instead, preserving all historical links.
    const hasDependencies =
      service._count.staffServices > 0 ||
      service._count.customerPackageUsageLogs > 0 ||
      service._count.servicePackageItems > 0 ||
      service._count.addonServiceMappings > 0;

    if (hasDependencies) {
      throw new ConflictException({
        code: 'CANNOT_DELETE_DEPENDENT_SERVICE',
        message:
          'This service cannot be hard-deleted because historical staff assignments, package items, or client bookings reference it. Please set its status to "Discontinued" instead to safely hide it while preserving records.',
        counts: service._count,
      });
    }

    // Soft delete
    const deleted = await this.prisma.sms_services.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        status: sms_services_status.inactive,
      },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_DELETE',
      { id: service.id, name: service.name },
      { deletedAt: deleted.deletedAt },
    );

    return {
      success: true,
      message: `Service "${service.name}" was successfully deleted.`,
    };
  }

  // ---------------------------------------------------------------------------
  // TASK 11.2 — SERVICE PRICING & BRANCH PRICE OVERRIDES
  // ---------------------------------------------------------------------------

  /**
   * List all branch pricing records & overrides for a service
   */
  async getServiceBranchPricing(serviceId: string, organizationId: string) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
      select: { id: true, name: true, basePriceAmount: true, baseDurationMinutes: true },
    });
    if (!service) throw new NotFoundException('Service not found.');

    const [overrides, branches] = await Promise.all([
      this.prisma.sms_serviceBranchPricing.findMany({
        where: { serviceId },
        include: {
          branch: { select: { id: true, name: true, code: true, status: true } },
          createdBy: { select: { id: true, displayName: true } },
        },
        orderBy: [{ effectiveFrom: 'desc' }],
      }),
      this.prisma.sms_branches.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, name: true, code: true, status: true },
        orderBy: { name: 'asc' },
      }),
    ]);

    const todayStr = new Date().toISOString().split('T')[0];

    // Compute effective pricing per branch
    const branchPricingSummary = branches.map((branch) => {
      const branchOverrides = overrides.filter((o) => o.branchId === branch.id);
      // Active override today: effectiveFrom <= today AND (effectiveTo == null OR effectiveTo >= today)
      const activeOverride = branchOverrides.find((o) => {
        const from = o.effectiveFrom.toISOString().split('T')[0];
        const to = o.effectiveTo ? o.effectiveTo.toISOString().split('T')[0] : null;
        return from <= todayStr && (!to || to >= todayStr);
      });

      // Scheduled future override: effectiveFrom > today
      const futureOverride = branchOverrides.find((o) => {
        const from = o.effectiveFrom.toISOString().split('T')[0];
        return from > todayStr;
      });

      return {
        branchId: branch.id,
        branchName: branch.name,
        branchCode: branch.code,
        branchStatus: branch.status,
        basePriceAmount: Number(service.basePriceAmount),
        baseDurationMinutes: service.baseDurationMinutes,
        effectivePriceAmount: activeOverride ? Number(activeOverride.priceAmount) : Number(service.basePriceAmount),
        effectiveDurationMinutes: activeOverride?.durationOverrideMinutes ?? service.baseDurationMinutes,
        isOverridden: Boolean(activeOverride),
        activeOverride: activeOverride || null,
        futureOverride: futureOverride || null,
        allOverrides: branchOverrides,
      };
    });

    return {
      service,
      branchPricingSummary,
    };
  }

  /**
   * Create a branch pricing override
   */
  async createBranchPricing(
    serviceId: string,
    organizationId: string,
    dto: CreateBranchPricingDto,
    user: AuthenticatedUser,
  ) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
    });
    if (!service) throw new NotFoundException('Service not found.');

    const branch = await this.prisma.sms_branches.findFirst({
      where: { id: dto.branchId, organizationId, deletedAt: null },
    });
    if (!branch) throw new NotFoundException('Branch not found in this organization.');

    // PRD: Branch selected for an override is Permanently Closed -> blocked
    if (branch.status === 'permanently_closed') {
      throw new BadRequestException({
        code: 'BRANCH_PERMANENTLY_CLOSED',
        message: `Branch "${branch.name}" is permanently closed and cannot receive new pricing overrides.`,
      });
    }

    this.assertValidPrice(dto.priceAmount, 'Override price');
    if (dto.durationOverrideMinutes !== undefined && dto.durationOverrideMinutes !== null) {
      this.assertValidDuration(dto.durationOverrideMinutes, 'Duration override');
    }

    const fromDate = new Date(dto.effectiveFrom);
    const toDate = dto.effectiveTo ? new Date(dto.effectiveTo) : null;

    if (toDate && toDate < fromDate) {
      throw new BadRequestException('Effective end date cannot be earlier than start date.');
    }

    // PRD: Prevent overlapping effective-date ranges for the same service and branch
    const existing = await this.prisma.sms_serviceBranchPricing.findMany({
      where: { serviceId, branchId: dto.branchId },
    });

    const hasOverlap = existing.some((o) => {
      const oFrom = new Date(o.effectiveFrom);
      const oTo = o.effectiveTo ? new Date(o.effectiveTo) : null;

      // Range [fromDate, toDate] overlaps with [oFrom, oTo] if:
      // (fromDate <= oTo || !oTo) && (oFrom <= toDate || !toDate)
      const afterOStart = !toDate || toDate >= oFrom;
      const beforeOEnd = !oTo || fromDate <= oTo;
      return afterOStart && beforeOEnd;
    });

    if (hasOverlap) {
      throw new ConflictException({
        code: 'PRICE_OVERRIDE_OVERLAP',
        message: 'An existing price override overlaps with the specified effective date range. Please set an end date on the existing override first.',
      });
    }

    const override = await this.prisma.sms_serviceBranchPricing.create({
      data: {
        serviceId,
        branchId: dto.branchId,
        priceAmount: new Prisma.Decimal(dto.priceAmount),
        durationOverrideMinutes: dto.durationOverrideMinutes ? Math.round(dto.durationOverrideMinutes) : null,
        effectiveFrom: fromDate,
        effectiveTo: toDate,
        createdById: user.id || null,
      },
      include: {
        branch: { select: { id: true, name: true, code: true } },
      },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_BRANCH_PRICING_CREATE',
      null,
      { serviceId, branchId: dto.branchId, priceAmount: override.priceAmount, effectiveFrom: override.effectiveFrom },
    );

    return override;
  }

  /**
   * Update an existing branch price override
   */
  async updateBranchPricing(
    overrideId: string,
    serviceId: string,
    organizationId: string,
    dto: UpdateBranchPricingDto,
    user: AuthenticatedUser,
  ) {
    const existing = await this.prisma.sms_serviceBranchPricing.findFirst({
      where: { id: overrideId, serviceId, service: { organizationId } },
    });
    if (!existing) throw new NotFoundException('Price override not found.');

    if (dto.priceAmount !== undefined) {
      this.assertValidPrice(dto.priceAmount, 'Override price');
    }
    if (dto.durationOverrideMinutes !== undefined && dto.durationOverrideMinutes !== null) {
      this.assertValidDuration(dto.durationOverrideMinutes, 'Duration override');
    }

    const fromDate = dto.effectiveFrom ? new Date(dto.effectiveFrom) : existing.effectiveFrom;
    const toDate = dto.effectiveTo !== undefined ? (dto.effectiveTo ? new Date(dto.effectiveTo) : null) : existing.effectiveTo;

    if (toDate && toDate < fromDate) {
      throw new BadRequestException('Effective end date cannot precede start date.');
    }

    const updated = await this.prisma.sms_serviceBranchPricing.update({
      where: { id: overrideId },
      data: {
        ...(dto.priceAmount !== undefined ? { priceAmount: new Prisma.Decimal(dto.priceAmount) } : {}),
        ...(dto.durationOverrideMinutes !== undefined
          ? { durationOverrideMinutes: dto.durationOverrideMinutes ? Math.round(dto.durationOverrideMinutes) : null }
          : {}),
        ...(dto.effectiveFrom ? { effectiveFrom: fromDate } : {}),
        ...(dto.effectiveTo !== undefined ? { effectiveTo: toDate } : {}),
      },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_BRANCH_PRICING_UPDATE',
      { priceAmount: existing.priceAmount },
      { priceAmount: updated.priceAmount },
    );

    return updated;
  }

  /**
   * Delete a branch price override
   */
  async deleteBranchPricing(
    overrideId: string,
    serviceId: string,
    organizationId: string,
    user: AuthenticatedUser,
  ) {
    const existing = await this.prisma.sms_serviceBranchPricing.findFirst({
      where: { id: overrideId, serviceId, service: { organizationId } },
    });
    if (!existing) throw new NotFoundException('Price override not found.');

    await this.prisma.sms_serviceBranchPricing.delete({ where: { id: overrideId } });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_BRANCH_PRICING_DELETE',
      { id: overrideId, priceAmount: existing.priceAmount },
      null,
    );

    return { success: true, message: 'Price override removed successfully.' };
  }

  /**
   * Centralized Pricing Resolution Contract
   * Used by POS, Calendar, and Online Booking engines.
   */
  async resolveEffectivePrice(serviceId: string, branchId: string, targetDate: Date = new Date()) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, deletedAt: null },
      select: {
        id: true,
        name: true,
        basePriceAmount: true,
        baseDurationMinutes: true,
        isTaxInclusive: true,
        taxRateOverridePercentage: true,
        defaultDiscountPercentage: true,
        status: true,
      },
    });

    if (!service) throw new NotFoundException('Service not found.');

    // Look for active override
    const targetDateStr = targetDate.toISOString().split('T')[0];
    const overrides = await this.prisma.sms_serviceBranchPricing.findMany({
      where: { serviceId, branchId },
      orderBy: { effectiveFrom: 'desc' },
    });

    const activeOverride = overrides.find((o) => {
      const from = o.effectiveFrom.toISOString().split('T')[0];
      const to = o.effectiveTo ? o.effectiveTo.toISOString().split('T')[0] : null;
      return from <= targetDateStr && (!to || to >= targetDateStr);
    });

    const priceAmount = activeOverride ? Number(activeOverride.priceAmount) : Number(service.basePriceAmount);
    const durationMinutes = activeOverride?.durationOverrideMinutes ?? service.baseDurationMinutes;

    return {
      serviceId,
      branchId,
      serviceName: service.name,
      priceAmount,
      durationMinutes,
      isTaxInclusive: service.isTaxInclusive,
      taxRateOverridePercentage: service.taxRateOverridePercentage ? Number(service.taxRateOverridePercentage) : null,
      defaultDiscountPercentage: Number(service.defaultDiscountPercentage),
      isOverrideApplied: Boolean(activeOverride),
      overrideId: activeOverride?.id || null,
      resolvedAt: targetDate,
    };
  }

  /**
   * Bulk Price Update Action
   * (e.g. increase selected services / all branch prices by 5%)
   */
  async bulkAdjustPrices(
    organizationId: string,
    dto: BulkPriceAdjustmentDto,
    user: AuthenticatedUser,
  ) {
    if (dto.percentageChange === 0) {
      throw new BadRequestException('Percentage change cannot be zero.');
    }
    if (dto.percentageChange < -99 || dto.percentageChange > 1000) {
      throw new BadRequestException('Percentage change must be between -99% and 1,000%.');
    }

    // Find services
    const services = await this.prisma.sms_services.findMany({
      where: {
        organizationId,
        deletedAt: null,
        ...(dto.serviceIds && dto.serviceIds.length > 0 ? { id: { in: dto.serviceIds } } : {}),
      },
      select: { id: true, name: true, basePriceAmount: true },
    });

    if (services.length === 0) {
      throw new NotFoundException('No matching services found for bulk price adjustment.');
    }

    // Find branches
    const branches = await this.prisma.sms_branches.findMany({
      where: {
        organizationId,
        deletedAt: null,
        status: { not: 'permanently_closed' },
        ...(dto.branchIds && dto.branchIds.length > 0 ? { id: { in: dto.branchIds } } : {}),
      },
      select: { id: true, name: true, code: true },
    });

    // Preview generation
    const preview: Array<{
      serviceId: string;
      serviceName: string;
      branchId: string;
      branchName: string;
      currentPrice: number;
      newPrice: number;
      difference: number;
      percentageChange: number;
      effectiveFrom: string;
    }> = [];
    const multiplier = 1 + dto.percentageChange / 100;

    for (const svc of services) {
      for (const br of branches) {
        const currentPrice = Number(svc.basePriceAmount);
        const newPrice = Math.max(1, Math.round(currentPrice * multiplier * 100) / 100);
        if (newPrice > ServicesService.MAX_PRICE_AMOUNT) {
          throw new BadRequestException(
            `Adjusted price for "${svc.name}" exceeds the maximum allowed limit of 99,999,999.99.`,
          );
        }

        preview.push({
          serviceId: svc.id,
          serviceName: svc.name,
          branchId: br.id,
          branchName: br.name,
          currentPrice,
          newPrice,
          difference: Math.round((newPrice - currentPrice) * 100) / 100,
          percentageChange: dto.percentageChange,
          effectiveFrom: dto.effectiveFrom,
        });
      }
    }

    if (dto.previewOnly) {
      return {
        previewOnly: true,
        totalItems: preview.length,
        percentageChange: dto.percentageChange,
        items: preview,
      };
    }

    // Execute transactional update
    const fromDate = new Date(dto.effectiveFrom);
    const toDate = dto.effectiveTo ? new Date(dto.effectiveTo) : null;

    await this.prisma.$transaction(async (tx) => {
      for (const item of preview) {
        // Upsert or replace future override for this branch & service
        const existing = await tx.sms_serviceBranchPricing.findFirst({
          where: { serviceId: item.serviceId, branchId: item.branchId, effectiveFrom: fromDate },
        });

        if (existing) {
          await tx.sms_serviceBranchPricing.update({
            where: { id: existing.id },
            data: {
              priceAmount: new Prisma.Decimal(item.newPrice),
              effectiveTo: toDate,
            },
          });
        } else {
          await tx.sms_serviceBranchPricing.create({
            data: {
              serviceId: item.serviceId,
              branchId: item.branchId,
              priceAmount: new Prisma.Decimal(item.newPrice),
              effectiveFrom: fromDate,
              effectiveTo: toDate,
              createdById: user.id || null,
            },
          });
        }
      }

      await tx.sms_auditLogs.create({
        data: {
          organizationId,
          performedById: user.id || null,
          action: 'SERVICE_BULK_PRICE_ADJUSTMENT',
          oldValue: { count: preview.length, percentageChange: dto.percentageChange },
          newValue: { effectiveFrom: dto.effectiveFrom, sample: preview.slice(0, 5) },
        },
      });
    });

    return {
      success: true,
      appliedCount: preview.length,
      percentageChange: dto.percentageChange,
      effectiveFrom: dto.effectiveFrom,
      items: preview,
    };
  }

  // ---------------------------------------------------------------------------
  // TASK 11.3 — SERVICE MEDIA
  // ---------------------------------------------------------------------------

  /**
   * Upload & attach service media (Thumbnail or Gallery)
   */
  async uploadServiceMedia(
    serviceId: string,
    organizationId: string,
    file: Express.Multer.File | undefined,
    dto: UploadServiceMediaDto,
    user: AuthenticatedUser,
  ) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
    });
    if (!service) throw new NotFoundException('Service not found.');

    let mediaUrl = dto.mediaUrl || '';

    if (file && file.buffer) {
      const dimensions = getImageDimensions(file.buffer);
      if (dimensions) {
        if (dto.mediaType === 'thumbnail') {
          const MIN_THUMB_W = 400;
          const MIN_THUMB_H = 400;
          if (dimensions.width < MIN_THUMB_W || dimensions.height < MIN_THUMB_H) {
            throw new BadRequestException({
              code: 'RESOLUTION_TOO_LOW',
              message: `Thumbnail image must be at least ${MIN_THUMB_W}x${MIN_THUMB_H}px (Received: ${dimensions.width}x${dimensions.height}px)`,
              dimensions,
            });
          }
        } else if (dto.mediaType === 'gallery') {
          const MIN_GAL_W = 800;
          const MIN_GAL_H = 600;
          if (dimensions.width < MIN_GAL_W || dimensions.height < MIN_GAL_H) {
            throw new BadRequestException({
              code: 'RESOLUTION_TOO_LOW',
              message: `Gallery image must be at least ${MIN_GAL_W}x${MIN_GAL_H}px (Received: ${dimensions.width}x${dimensions.height}px)`,
              dimensions,
            });
          }
        }
      }

      const uploaded = await this.storageService.uploadFile(file, StorageFolder.SERVICES);
      mediaUrl = uploaded.url || uploaded.fileUrl;
    }

    if (!mediaUrl) {
      throw new BadRequestException('No image file or valid mediaUrl provided.');
    }

    // If uploading a thumbnail, replace any existing thumbnail record for this service
    if (dto.mediaType === 'thumbnail') {
      const existingThumb = await this.prisma.sms_serviceMedia.findFirst({
        where: { serviceId, mediaType: 'thumbnail' },
      });

      if (existingThumb) {
        return this.prisma.sms_serviceMedia.update({
          where: { id: existingThumb.id },
          data: {
            mediaUrl,
            altText: dto.altText !== undefined ? dto.altText.trim() : existingThumb.altText,
          },
        });
      }
    }

    // Determine display order
    let displayOrder = dto.displayOrder ?? 0;
    if (dto.displayOrder === undefined) {
      const maxOrder = await this.prisma.sms_serviceMedia.aggregate({
        where: { serviceId, mediaType: dto.mediaType },
        _max: { displayOrder: true },
      });
      displayOrder = (maxOrder._max.displayOrder ?? -1) + 1;
    }

    const media = await this.prisma.sms_serviceMedia.create({
      data: {
        serviceId,
        mediaType: dto.mediaType,
        mediaUrl,
        altText: dto.altText?.trim() || `${service.name} ${dto.mediaType}`,
        displayOrder,
        uploadedById: user.id || null,
      },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_MEDIA_UPLOAD',
      null,
      { id: media.id, mediaType: media.mediaType, mediaUrl: media.mediaUrl },
    );

    return media;
  }

  /**
   * Update service media metadata
   */
  async updateServiceMedia(
    mediaId: string,
    serviceId: string,
    organizationId: string,
    dto: UpdateServiceMediaDto,
  ) {
    const existing = await this.prisma.sms_serviceMedia.findFirst({
      where: { id: mediaId, serviceId, service: { organizationId } },
    });
    if (!existing) throw new NotFoundException('Media item not found.');

    return this.prisma.sms_serviceMedia.update({
      where: { id: mediaId },
      data: {
        ...(dto.altText !== undefined ? { altText: dto.altText.trim() } : {}),
        ...(dto.displayOrder !== undefined ? { displayOrder: dto.displayOrder } : {}),
      },
    });
  }

  /**
   * Delete service media
   */
  async deleteServiceMedia(
    mediaId: string,
    serviceId: string,
    organizationId: string,
    user: AuthenticatedUser,
  ) {
    const existing = await this.prisma.sms_serviceMedia.findFirst({
      where: { id: mediaId, serviceId, service: { organizationId } },
    });
    if (!existing) throw new NotFoundException('Media item not found.');

    await this.prisma.sms_serviceMedia.delete({ where: { id: mediaId } });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_MEDIA_DELETE',
      { id: mediaId, mediaType: existing.mediaType },
      null,
    );

    return { success: true, message: 'Media removed successfully.' };
  }

  /**
   * Reorder gallery thumbnails transactionally
   */
  async reorderGallery(
    serviceId: string,
    organizationId: string,
    dto: ReorderGalleryDto,
  ) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
    });
    if (!service) throw new NotFoundException('Service not found.');

    await this.prisma.$transaction(
      dto.mediaIds.map((mediaId, index) =>
        this.prisma.sms_serviceMedia.update({
          where: { id: mediaId },
          data: { displayOrder: index },
        }),
      ),
    );

    return { success: true, message: 'Gallery display order updated.' };
  }

  // ---------------------------------------------------------------------------
  // TASK 11.4 — SERVICE BRANCH AVAILABILITY
  // ---------------------------------------------------------------------------

  /**
   * Get branch availability configuration & staff impact analysis
   */
  async getBranchAvailability(serviceId: string, organizationId: string) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!service) throw new NotFoundException('Service not found.');

    const [allBranches, explicitRestrictions, staffAssignments] = await Promise.all([
      this.prisma.sms_branches.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, name: true, code: true, status: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.sms_serviceBranchAvailability.findMany({
        where: { serviceId },
      }),
      this.prisma.sms_staffServices.findMany({
        where: { serviceId, isActive: true },
        include: {
          staff: {
            select: {
              id: true,
              fullName: true,
              homeBranchId: true,
              homeBranch: { select: { id: true, name: true } },
              staffBranchAssignments: {
                select: { branchId: true, branch: { select: { id: true, name: true } } },
              },
            },
          },
        },
      }),
    ]);

    const isAvailableEverywhere = explicitRestrictions.length === 0;

    const branchesWithStatus = allBranches.map((br) => {
      const record = explicitRestrictions.find((r) => r.branchId === br.id);
      const isAvailable = isAvailableEverywhere ? true : Boolean(record?.isAvailable);

      // Find staff assigned to this service at this branch
      const assignedStaffAtBranch = staffAssignments
        .filter((sa) => {
          const isHome = sa.staff.homeBranchId === br.id;
          const isSecondary = sa.staff.staffBranchAssignments.some((sba) => sba.branchId === br.id);
          return isHome || isSecondary;
        })
        .map((sa) => ({
          staffId: sa.staff.id,
          displayName: sa.staff.fullName,
        }));

      return {
        branchId: br.id,
        name: br.name,
        code: br.code,
        status: br.status,
        isAvailable,
        assignedStaffCount: assignedStaffAtBranch.length,
        assignedStaff: assignedStaffAtBranch,
      };
    });

    return {
      serviceId,
      serviceName: service.name,
      availableEverywhere: isAvailableEverywhere,
      branches: branchesWithStatus,
    };
  }

  /**
   * Update branch availability restrictions
   */
  async updateBranchAvailability(
    serviceId: string,
    organizationId: string,
    dto: UpdateBranchAvailabilityDto,
    user: AuthenticatedUser,
  ) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
    });
    if (!service) throw new NotFoundException('Service not found.');

    const allBranches = await this.prisma.sms_branches.findMany({
      where: { organizationId, deletedAt: null },
      select: { id: true, name: true },
    });

    // PRD: All branches deselected -> blocked with suggestion to set status to Discontinued
    if (!dto.availableEverywhere) {
      if (!dto.availableBranchIds || dto.availableBranchIds.length === 0) {
        throw new BadRequestException({
          code: 'ALL_BRANCHES_DESELECTED',
          message:
            'A service must be available in at least one branch. If you wish to stop offering this service everywhere, please discontinue the service instead.',
        });
      }
    }

    // Detect staff assigned to service at branches that are being excluded
    const staffAssignments = await this.prisma.sms_staffServices.findMany({
      where: { serviceId, isActive: true },
      include: {
        staff: {
          select: {
            id: true,
            fullName: true,
            homeBranchId: true,
            homeBranch: { select: { id: true, name: true } },
            staffBranchAssignments: {
              select: { branchId: true, branch: { select: { id: true, name: true } } },
            },
          },
        },
      },
    });

    const staffImpactWarnings: Array<{ staffName: string; branchName: string }> = [];

    if (!dto.availableEverywhere && dto.availableBranchIds) {
      const allowedSet = new Set(dto.availableBranchIds);

      for (const sa of staffAssignments) {
        const staffBranches = [
          ...(sa.staff.homeBranchId ? [{ id: sa.staff.homeBranchId, name: sa.staff.homeBranch?.name || 'Home' }] : []),
          ...sa.staff.staffBranchAssignments.map((b) => ({ id: b.branchId, name: b.branch.name })),
        ];

        for (const sb of staffBranches) {
          if (!allowedSet.has(sb.id)) {
            staffImpactWarnings.push({
              staffName: sa.staff.fullName,
              branchName: sb.name,
            });
          }
        }
      }
    }

    // Execute database updates
    await this.prisma.$transaction(async (tx) => {
      // Clear existing availability restriction records
      await tx.sms_serviceBranchAvailability.deleteMany({ where: { serviceId } });

      if (!dto.availableEverywhere && dto.availableBranchIds) {
        const allowedSet = new Set(dto.availableBranchIds);
        for (const br of allBranches) {
          await tx.sms_serviceBranchAvailability.create({
            data: {
              serviceId,
              branchId: br.id,
              isAvailable: allowedSet.has(br.id),
              createdById: user.id || null,
            },
          });
        }
      }

      await tx.sms_auditLogs.create({
        data: {
          organizationId,
          performedById: user.id || null,
          action: 'SERVICE_BRANCH_AVAILABILITY_UPDATE',
          oldValue: Prisma.JsonNull,
          newValue: {
            availableEverywhere: dto.availableEverywhere,
            availableBranchIds: dto.availableBranchIds || [],
            impactWarningsCount: staffImpactWarnings.length,
          },
        },
      });
    });

    return {
      success: true,
      availableEverywhere: dto.availableEverywhere,
      staffImpactWarnings,
      message: dto.availableEverywhere
        ? 'Service is now available at all organization branches.'
        : `Service availability restricted to ${dto.availableBranchIds?.length || 0} branches.`,
    };
  }

  // ---------------------------------------------------------------------------
  // TASK 11.5 — COMMISSION CONFIGURATION
  // ---------------------------------------------------------------------------

  /**
   * Get service commission defaults
   */
  async getCommissionDefaults(serviceId: string, organizationId: string) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!service) throw new NotFoundException('Service not found.');

    const [defaults, staffOverrides] = await Promise.all([
      this.prisma.sms_serviceCommissionDefaults.findFirst({
        where: { serviceId },
      }),
      this.prisma.sms_staffCommissionRates.findMany({
        where: { serviceId },
        include: {
          staff: { select: { id: true, fullName: true } },
        },
      }),
    ]);

    return {
      serviceId,
      serviceName: service.name,
      defaults: defaults || {
        isCommissionEligible: true,
        commissionType: sms_commission_type.percentage,
        commissionValue: 0.0,
        effectiveFrom: new Date().toISOString().split('T')[0],
        effectiveTo: null,
      },
      staffOverridesCount: staffOverrides.length,
      staffOverrides: staffOverrides.map((so) => ({
        id: so.id,
        staffId: so.staffId,
        staffName: so.staff.fullName,
        commissionType: so.commissionType,
        commissionValue: Number(so.commissionValue),
        isCommissionEligible: so.isCommissionEligible,
      })),
    };
  }

  /**
   * Update service commission defaults
   */
  async updateCommissionDefaults(
    serviceId: string,
    organizationId: string,
    dto: UpdateCommissionDefaultsDto,
    user: AuthenticatedUser,
  ) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
    });
    if (!service) throw new NotFoundException('Service not found.');

    if (dto.commissionType === 'percentage' && (dto.commissionValue || 0) > 100) {
      throw new BadRequestException('Percentage commission cannot exceed 100%.');
    }
    if ((dto.commissionValue || 0) < 0) {
      throw new BadRequestException('Commission value cannot be negative.');
    }
    if ((dto.commissionValue || 0) > ServicesService.MAX_PRICE_AMOUNT) {
      throw new BadRequestException('Commission value cannot exceed 99,999,999.99.');
    }

    const fromDate = new Date(dto.effectiveFrom);
    const toDate = dto.effectiveTo ? new Date(dto.effectiveTo) : null;
    if (toDate && toDate < fromDate) {
      throw new BadRequestException('Effective end date cannot precede start date.');
    }

    // Check conflict warning: Service marked commission-ineligible while staff overrides exist
    let staffOverrideWarning: string | null = null;
    if (!dto.isCommissionEligible) {
      const staffOverridesCount = await this.prisma.sms_staffCommissionRates.count({
        where: { serviceId },
      });
      if (staffOverridesCount > 0) {
        staffOverrideWarning = `${staffOverridesCount} staff member(s) have individual commission overrides for this service. Because this service is now marked commission-ineligible, those staff overrides will be treated as dormant and will yield 0 commission.`;
      }
    }

    const updated = await this.prisma.sms_serviceCommissionDefaults.upsert({
      where: { serviceId },
      update: {
        isCommissionEligible: dto.isCommissionEligible,
        commissionType: dto.commissionType || sms_commission_type.percentage,
        commissionValue: new Prisma.Decimal(dto.commissionValue || 0),
        effectiveFrom: fromDate,
        effectiveTo: toDate,
      },
      create: {
        serviceId,
        isCommissionEligible: dto.isCommissionEligible,
        commissionType: dto.commissionType || sms_commission_type.percentage,
        commissionValue: new Prisma.Decimal(dto.commissionValue || 0),
        effectiveFrom: fromDate,
        effectiveTo: toDate,
      },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_COMMISSION_UPDATE',
      null,
      { isCommissionEligible: updated.isCommissionEligible, commissionValue: updated.commissionValue },
    );

    return {
      ...updated,
      staffOverrideWarning,
    };
  }

  // ---------------------------------------------------------------------------
  // TASK 11.6 — REQUIRED PRODUCTS (BILL OF MATERIALS)
  // ---------------------------------------------------------------------------

  /**
   * Get all required products & calculated estimated product cost
   */
  async getRequiredProducts(serviceId: string, organizationId: string) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
      select: { id: true, name: true, basePriceAmount: true },
    });
    if (!service) throw new NotFoundException('Service not found.');

    const items = await this.prisma.sms_serviceRequiredProducts.findMany({
      where: { serviceId },
      orderBy: { createdAt: 'asc' },
    });

    // Mock unit cost estimation contract until Module 23 is populated:
    // Standard consumable units (e.g. ₹2/ml, ₹1.5/g, ₹50/unit)
    const UNIT_ESTIMATED_COSTS: Record<string, number> = {
      ml: 2.0,
      g: 1.5,
      units: 50.0,
      bottle: 200.0,
      pack: 150.0,
    };

    let totalEstimatedProductCost = 0;

    const enrichedItems = items.map((item) => {
      const qty = Number(item.quantityPerService);
      const unitKey = (item.unit || '').toLowerCase().trim();
      const unitCost = UNIT_ESTIMATED_COSTS[unitKey] ?? 10.0;
      const lineCost = Math.round(qty * unitCost * 100) / 100;

      if (item.isMandatory) {
        totalEstimatedProductCost += lineCost;
      }

      return {
        id: item.id,
        serviceId: item.serviceId,
        productId: item.productId,
        quantityPerService: qty,
        unit: item.unit,
        isMandatory: item.isMandatory,
        unitCost,
        estimatedLineCost: lineCost,
        createdAt: item.createdAt,
      };
    });

    totalEstimatedProductCost = Math.round(totalEstimatedProductCost * 100) / 100;
    const basePrice = Number(service.basePriceAmount);
    const estimatedMargin = Math.max(0, Math.round((basePrice - totalEstimatedProductCost) * 100) / 100);
    const marginPercentage = basePrice > 0 ? Math.round((estimatedMargin / basePrice) * 1000) / 10 : 0;

    return {
      serviceId,
      serviceName: service.name,
      basePriceAmount: basePrice,
      totalEstimatedProductCost,
      estimatedMargin,
      marginPercentage,
      items: enrichedItems,
    };
  }

  /**
   * Add required product to Bill of Materials
   */
  async addRequiredProduct(
    serviceId: string,
    organizationId: string,
    dto: AddRequiredProductDto,
    user: AuthenticatedUser,
  ) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
    });
    if (!service) throw new NotFoundException('Service not found.');

    if (!Number.isFinite(dto.quantityPerService) || dto.quantityPerService <= 0) {
      throw new BadRequestException('Quantity per service must be greater than zero.');
    }
    if (dto.quantityPerService > ServicesService.MAX_PRODUCT_QTY) {
      throw new BadRequestException('Quantity per service cannot exceed 999,999.99.');
    }

    // Check duplicate mapping
    const existing = await this.prisma.sms_serviceRequiredProducts.findFirst({
      where: { serviceId, productId: dto.productId },
    });

    if (existing) {
      throw new ConflictException({
        code: 'PRODUCT_ALREADY_MAPPED',
        message: 'This product is already mapped to this service. Please adjust the existing quantity instead.',
      });
    }

    const created = await this.prisma.sms_serviceRequiredProducts.create({
      data: {
        serviceId,
        productId: dto.productId,
        quantityPerService: new Prisma.Decimal(dto.quantityPerService),
        unit: dto.unit.trim(),
        isMandatory: dto.isMandatory ?? true,
      },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_REQUIRED_PRODUCT_ADD',
      null,
      { serviceId, productId: dto.productId, quantity: dto.quantityPerService },
    );

    return created;
  }

  /**
   * Update required product line item
   */
  async updateRequiredProduct(
    mappingId: string,
    serviceId: string,
    organizationId: string,
    dto: UpdateRequiredProductDto,
  ) {
    const existing = await this.prisma.sms_serviceRequiredProducts.findFirst({
      where: { id: mappingId, serviceId, service: { organizationId } },
    });
    if (!existing) throw new NotFoundException('Required product item not found.');

    if (dto.quantityPerService !== undefined) {
      if (!Number.isFinite(dto.quantityPerService) || dto.quantityPerService <= 0) {
        throw new BadRequestException('Quantity must be greater than zero.');
      }
      if (dto.quantityPerService > ServicesService.MAX_PRODUCT_QTY) {
        throw new BadRequestException('Quantity cannot exceed 999,999.99.');
      }
    }

    return this.prisma.sms_serviceRequiredProducts.update({
      where: { id: mappingId },
      data: {
        ...(dto.quantityPerService !== undefined ? { quantityPerService: new Prisma.Decimal(dto.quantityPerService) } : {}),
        ...(dto.unit !== undefined ? { unit: dto.unit.trim() } : {}),
        ...(dto.isMandatory !== undefined ? { isMandatory: dto.isMandatory } : {}),
      },
    });
  }

  /**
   * Delete required product line item
   */
  async deleteRequiredProduct(
    mappingId: string,
    serviceId: string,
    organizationId: string,
    user: AuthenticatedUser,
  ) {
    const existing = await this.prisma.sms_serviceRequiredProducts.findFirst({
      where: { id: mappingId, serviceId, service: { organizationId } },
    });
    if (!existing) throw new NotFoundException('Required product item not found.');

    await this.prisma.sms_serviceRequiredProducts.delete({ where: { id: mappingId } });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_REQUIRED_PRODUCT_DELETE',
      { id: mappingId },
      null,
    );

    return { success: true, message: 'Product requirement removed.' };
  }

  // ---------------------------------------------------------------------------
  // TASK 11.7 — REQUIRED RESOURCES
  // ---------------------------------------------------------------------------

  /**
   * Get all required resources & branch compatibility analysis
   */
  async getRequiredResources(serviceId: string, organizationId: string) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!service) throw new NotFoundException('Service not found.');

    const [requiredResources, branchAvailability, orgBranches, existingResources] = await Promise.all([
      this.prisma.sms_serviceRequiredResources.findMany({
        where: { serviceId },
        include: {
          resourceType: { select: { id: true, name: true, category: true, status: true } },
        },
      }),
      this.prisma.sms_serviceBranchAvailability.findMany({
        where: { serviceId },
      }),
      this.prisma.sms_branches.findMany({
        where: { organizationId, deletedAt: null, status: 'active' },
        select: { id: true, name: true },
      }),
      this.prisma.sms_resources.findMany({
        where: { organizationId, deletedAt: null, status: 'active' },
        select: { id: true, branchId: true, resourceTypeId: true, capacity: true },
      }),
    ]);

    // Determine applicable branches where this service is offered
    const isEverywhere = branchAvailability.length === 0;
    const applicableBranches = isEverywhere
      ? orgBranches
      : orgBranches.filter((br) =>
          branchAvailability.some((ba) => ba.branchId === br.id && ba.isAvailable),
        );

    // Verify branch compatibility
    // If a required resource type is missing or insufficient at an applicable branch, generate a warning.
    const branchCompatibilityWarnings: Array<{
      branchId: string;
      branchName: string;
      missingResourceTypeId: string;
      missingResourceTypeName: string;
      requirementLevel: string;
      quantityRequired: number;
    }> = [];

    for (const req of requiredResources) {
      for (const br of applicableBranches) {
        const branchMatchingResources = existingResources.filter(
          (r) => r.branchId === br.id && r.resourceTypeId === req.resourceTypeId,
        );
        const totalBranchCapacity = branchMatchingResources.reduce((sum, r) => sum + r.capacity, 0);

        if (totalBranchCapacity < req.quantityRequired) {
          branchCompatibilityWarnings.push({
            branchId: br.id,
            branchName: br.name,
            missingResourceTypeId: req.resourceTypeId,
            missingResourceTypeName: req.resourceType.name,
            requirementLevel: req.requirementLevel,
            quantityRequired: req.quantityRequired,
          });
        }
      }
    }

    return {
      serviceId,
      serviceName: service.name,
      items: requiredResources,
      branchCompatibilityWarnings,
    };
  }

  /**
   * Add required resource
   */
  async addRequiredResource(
    serviceId: string,
    organizationId: string,
    dto: AddRequiredResourceDto,
    user: AuthenticatedUser,
  ) {
    const service = await this.prisma.sms_services.findFirst({
      where: { id: serviceId, organizationId, deletedAt: null },
    });
    if (!service) throw new NotFoundException('Service not found.');

    const resourceType = await this.prisma.sms_resourceTypes.findFirst({
      where: { id: dto.resourceTypeId, organizationId },
    });
    if (!resourceType) throw new NotFoundException('Resource type not found in this organization.');
    if (resourceType.status !== 'active') {
      throw new BadRequestException({
        code: 'INACTIVE_RESOURCE_TYPE',
        message: `Resource type "${resourceType.name}" is inactive and cannot be added to new required-resource mappings.`,
      });
    }

    // Duplicate check
    const existing = await this.prisma.sms_serviceRequiredResources.findFirst({
      where: { serviceId, resourceTypeId: dto.resourceTypeId },
    });
    if (existing) {
      throw new ConflictException({
        code: 'RESOURCE_ALREADY_MAPPED',
        message: 'This resource type is already required by this service. Please adjust the existing quantity or requirement level.',
      });
    }

    const qty = dto.quantityRequired ?? 1;
    if (!Number.isInteger(qty) || qty < 1 || qty > ServicesService.MAX_RESOURCE_QTY) {
      throw new BadRequestException('Quantity required must be a whole number between 1 and 1,000.');
    }

    const created = await this.prisma.sms_serviceRequiredResources.create({
      data: {
        serviceId,
        resourceTypeId: dto.resourceTypeId,
        quantityRequired: dto.quantityRequired || 1,
        requirementLevel: dto.requirementLevel || sms_serviceRequiredResources_requirementLevel.required,
      },
      include: {
        resourceType: { select: { id: true, name: true, category: true } },
      },
    });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_REQUIRED_RESOURCE_ADD',
      null,
      { serviceId, resourceTypeId: dto.resourceTypeId, quantity: dto.quantityRequired },
    );

    return created;
  }

  /**
   * Update required resource
   */
  async updateRequiredResource(
    mappingId: string,
    serviceId: string,
    organizationId: string,
    dto: UpdateRequiredResourceDto,
  ) {
    const existing = await this.prisma.sms_serviceRequiredResources.findFirst({
      where: { id: mappingId, serviceId, service: { organizationId } },
    });
    if (!existing) throw new NotFoundException('Required resource not found.');

    if (
      dto.quantityRequired !== undefined &&
      (!Number.isInteger(dto.quantityRequired) ||
        dto.quantityRequired < 1 ||
        dto.quantityRequired > ServicesService.MAX_RESOURCE_QTY)
    ) {
      throw new BadRequestException('Quantity required must be a whole number between 1 and 1,000.');
    }

    return this.prisma.sms_serviceRequiredResources.update({
      where: { id: mappingId },
      data: {
        ...(dto.quantityRequired !== undefined ? { quantityRequired: dto.quantityRequired } : {}),
        ...(dto.requirementLevel !== undefined ? { requirementLevel: dto.requirementLevel } : {}),
      },
      include: {
        resourceType: { select: { id: true, name: true, category: true } },
      },
    });
  }

  /**
   * Delete required resource
   */
  async deleteRequiredResource(
    mappingId: string,
    serviceId: string,
    organizationId: string,
    user: AuthenticatedUser,
  ) {
    const existing = await this.prisma.sms_serviceRequiredResources.findFirst({
      where: { id: mappingId, serviceId, service: { organizationId } },
    });
    if (!existing) throw new NotFoundException('Required resource not found.');

    await this.prisma.sms_serviceRequiredResources.delete({ where: { id: mappingId } });

    await this.recordAuditLog(
      organizationId,
      user.id,
      'SERVICE_REQUIRED_RESOURCE_DELETE',
      { id: mappingId },
      null,
    );

    return { success: true, message: 'Resource requirement removed.' };
  }

  // ---------------------------------------------------------------------------
  // HELPER: AUDIT LOGGING
  // ---------------------------------------------------------------------------
  private async recordAuditLog(
    organizationId: string,
    performedById: string | undefined,
    action: string,
    oldValue: any,
    newValue: any,
  ) {
    try {
      await this.prisma.sms_auditLogs.create({
        data: {
          organizationId,
          performedById: performedById || null,
          action,
          oldValue: oldValue ? JSON.parse(JSON.stringify(oldValue)) : Prisma.JsonNull,
          newValue: newValue ? JSON.parse(JSON.stringify(newValue)) : Prisma.JsonNull,
        },
      });
    } catch (err) {
      console.error('Audit logging failed:', err);
    }
  }
}
