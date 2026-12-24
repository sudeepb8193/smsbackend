import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { StorageService } from '../../../shared/storage/storage.service';
import { StorageFolder } from '../../../shared/storage/enums/storage-folder.enum';
import { CreateServiceCategoryDto } from '../dto/create-service-category.dto';
import { UpdateServiceCategoryDto } from '../dto/update-service-category.dto';
import { ReorderCategoriesDto } from '../dto/reorder-categories.dto';
import { UpdateBranchCategorySettingsDto } from '../dto/update-branch-category-settings.dto';
import { QueryCategoryDto } from '../dto/query-category.dto';
import { CreateCategoryMediaDto } from '../dto/create-category-media.dto';
import { UpdateCategoryMediaDto } from '../dto/update-category-media.dto';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { slugify } from '../utils/slug.util';
import { getImageDimensions } from '../utils/image-dimension.util';
import { sms_activeInactive, sms_serviceCategoryMedia_mediaType } from '@prisma/client';

export interface CategoryTreeItem {
  id: string;
  organizationId: string;
  parentCategoryId: string | null;
  name: string;
  slug: string;
  description: string | null;
  iconKey: string | null;
  displayOrder: number;
  status: sms_activeInactive;
  createdAt: Date;
  updatedAt: Date;
  servicesCount: number;
  branchSettings: {
    isVisible: boolean;
    branchDisplayOrder: number | null;
    isInherited: boolean;
  };
  media: Array<{
    id: string;
    mediaType: sms_serviceCategoryMedia_mediaType;
    mediaUrl: string;
    altText: string | null;
    displayOrder: number;
  }>;
  children: CategoryTreeItem[];
  services?: Array<{
    id: string;
    name: string;
    slug: string;
    basePriceAmount: number;
    baseDurationMinutes: number;
    status: string;
  }>;
}

export interface PaginatedCategoryTreeResult {
  items: CategoryTreeItem[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

@Injectable()
export class ServiceCategoryService {
  private readonly logger = new Logger(ServiceCategoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  /**
   * 1. Retrieve paginated 2-level category hierarchy tree for an organization.
   * Supports backend filtering by branchId, status, includeInactive, search,
   * and defaults to page=1, limit=10.
   */
  async getCategoryTree(
    organizationId: string,
    query: QueryCategoryDto,
    _user?: AuthenticatedUser,
  ): Promise<PaginatedCategoryTreeResult> {
    const whereClause: any = {
      organizationId,
      deletedAt: null,
    };

    const requestedStatus = query.status;
    if (
      requestedStatus === 'active' ||
      (!requestedStatus && query.includeInactive === false)
    ) {
      whereClause.status = 'active';
    }

    // Fetch all categories under this tenant
    const rawCategories = await this.prisma.sms_serviceCategories.findMany({
      where: whereClause,
      include: {
        _count: {
          select: {
            services: {
              where: { deletedAt: null },
            },
          },
        },
        services: {
          where: { deletedAt: null },
          select: {
            id: true,
            name: true,
            slug: true,
            basePriceAmount: true,
            baseDurationMinutes: true,
            status: true,
          },
          orderBy: { name: 'asc' },
        },
        serviceCategoryBranchSettings: query.branchId
          ? {
              where: { branchId: query.branchId },
            }
          : true,
        serviceCategoryMedia: {
          orderBy: { displayOrder: 'asc' },
        },
      },
      orderBy: {
        displayOrder: 'asc',
      },
    });

    const branchId = query.branchId;

    // Helper to extract branch settings
    const resolveBranchSettings = (cat: (typeof rawCategories)[0]) => {
      if (!branchId) {
        return {
          isVisible: cat.status === 'active',
          branchDisplayOrder: null,
          isInherited: true,
        };
      }
      const setting = cat.serviceCategoryBranchSettings.find(
        (s) => s.branchId === branchId,
      );
      if (setting) {
        return {
          isVisible: setting.isVisible,
          branchDisplayOrder: setting.branchDisplayOrder,
          isInherited: false,
        };
      }
      return {
        isVisible: cat.status === 'active',
        branchDisplayOrder: null,
        isInherited: true,
      };
    };

    // Separate parents and children
    const parents: CategoryTreeItem[] = [];
    const childrenMap = new Map<string, CategoryTreeItem[]>();

    for (const cat of rawCategories) {
      const bSettings = resolveBranchSettings(cat);
      const item: CategoryTreeItem = {
        id: cat.id,
        organizationId: cat.organizationId,
        parentCategoryId: cat.parentCategoryId,
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
        iconKey: cat.iconKey,
        displayOrder: cat.displayOrder,
        status: cat.status,
        createdAt: cat.createdAt,
        updatedAt: cat.updatedAt,
        servicesCount: cat._count.services,
        branchSettings: bSettings,
        media: cat.serviceCategoryMedia.map((m) => ({
          id: m.id,
          mediaType: m.mediaType,
          mediaUrl: m.mediaUrl,
          altText: m.altText,
          displayOrder: m.displayOrder,
        })),
        services: ((cat as any).services || []).map((s: any) => ({
          id: s.id,
          name: s.name,
          slug: s.slug,
          basePriceAmount: Number(s.basePriceAmount),
          baseDurationMinutes: s.baseDurationMinutes,
          status: s.status,
        })),
        children: [],
      };

      if (!cat.parentCategoryId) {
        parents.push(item);
      } else {
        const list = childrenMap.get(cat.parentCategoryId) || [];
        list.push(item);
        childrenMap.set(cat.parentCategoryId, list);
      }
    }

    // Attach children to parents and sort
    for (const parent of parents) {
      const children = childrenMap.get(parent.id) || [];
      // Sort children by branchDisplayOrder if present, else global displayOrder
      children.sort((a, b) => {
        const orderA = a.branchSettings.branchDisplayOrder ?? a.displayOrder;
        const orderB = b.branchSettings.branchDisplayOrder ?? b.displayOrder;
        return orderA - orderB;
      });

      // If parent is hidden at this branch, cascade effective visibility to children
      if (!parent.branchSettings.isVisible) {
        for (const child of children) {
          child.branchSettings.isVisible = false;
        }
      }

      parent.children = children;
    }

    // Sort parents by branchDisplayOrder if present, else global displayOrder
    parents.sort((a, b) => {
      const orderA = a.branchSettings.branchDisplayOrder ?? a.displayOrder;
      const orderB = b.branchSettings.branchDisplayOrder ?? b.displayOrder;
      return orderA - orderB;
    });

    // Handle backend status filter (inactive can match parent or child subcategories)
    let filteredParents = parents;
    if (requestedStatus === 'active') {
      filteredParents = filteredParents
        .filter((p) => p.status === 'active')
        .map((p) => ({
          ...p,
          children: p.children.filter((c) => c.status === 'active'),
        }));
    } else if (requestedStatus === 'inactive') {
      filteredParents = filteredParents.filter((p) => {
        if (p.status === 'inactive') return true;
        const inactiveChildren = p.children.filter(
          (c) => c.status === 'inactive',
        );
        if (inactiveChildren.length > 0) {
          p.children = inactiveChildren;
          return true;
        }
        return false;
      });
    }

    // Handle backend search filter if requested
    if (query.search?.trim()) {
      const term = query.search.toLowerCase().trim();
      filteredParents = filteredParents.filter((p) => {
        const parentMatch =
          p.name.toLowerCase().includes(term) ||
          p.slug.toLowerCase().includes(term) ||
          (p.description || '').toLowerCase().includes(term);
        const matchingChildren = p.children.filter(
          (c) =>
            c.name.toLowerCase().includes(term) ||
            c.slug.toLowerCase().includes(term) ||
            (c.description || '').toLowerCase().includes(term),
        );

        if (parentMatch) {
          return true; // Keep parent and all children
        }

        if (matchingChildren.length > 0) {
          p.children = matchingChildren; // Keep parent with matching children
          return true;
        }

        return false;
      });
    }

    const total = filteredParents.length;
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const skip = (page - 1) * limit;
    const items = filteredParents.slice(skip, skip + limit);

    return {
      items,
      meta: {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  /**
   * 2. Retrieve single category detail
   */
  async getCategoryById(id: string, organizationId: string) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: {
        id,
        organizationId,
        deletedAt: null,
      },
      include: {
        parent: {
          select: { id: true, name: true, slug: true, status: true },
        },
        children: {
          where: { deletedAt: null },
          orderBy: { displayOrder: 'asc' },
          include: {
            _count: { select: { services: { where: { deletedAt: null } } } },
          },
        },
        serviceCategoryBranchSettings: {
          include: {
            branch: { select: { id: true, name: true, code: true } },
          },
        },
        serviceCategoryMedia: {
          orderBy: { displayOrder: 'asc' },
        },
        services: {
          where: { deletedAt: null },
          select: {
            id: true,
            name: true,
            slug: true,
            basePriceAmount: true,
            baseDurationMinutes: true,
            status: true,
          },
          orderBy: { name: 'asc' },
        },
        _count: {
          select: { services: { where: { deletedAt: null } } },
        },
      },
    });

    if (!category) {
      throw new NotFoundException('Service category not found or access denied');
    }

    return category;
  }

  /**
   * 3. Create a new top-level category or subcategory
   */
  async createCategory(
    organizationId: string,
    dto: CreateServiceCategoryDto,
    user: AuthenticatedUser,
  ) {
    const targetSlug = dto.slug?.trim() ? slugify(dto.slug) : slugify(dto.name);
    if (!targetSlug) {
      throw new BadRequestException('A valid category name or slug is required');
    }

    // Check slug uniqueness in this organization
    const existingSlug = await this.prisma.sms_serviceCategories.findFirst({
      where: {
        organizationId,
        slug: targetSlug,
        deletedAt: null,
      },
    });

    if (existingSlug) {
      throw new ConflictException({
        code: 'DUPLICATE_CATEGORY_SLUG',
        message: `Category slug "${targetSlug}" already exists in your salon. Please choose another slug.`,
      });
    }

    // If parent category is specified, enforce 2-level hierarchy
    if (dto.parentCategoryId) {
      const parent = await this.prisma.sms_serviceCategories.findFirst({
        where: {
          id: dto.parentCategoryId,
          organizationId,
          deletedAt: null,
        },
      });

      if (!parent) {
        throw new NotFoundException('Specified parent category does not exist in this organization');
      }

      // PDF Requirement: Maximum 2 levels deep
      if (parent.parentCategoryId) {
        throw new BadRequestException(
          'Cannot nest a subcategory under another subcategory. Maximum hierarchy depth is 2 levels.',
        );
      }
    }

    // Calculate sibling display order: max(displayOrder) + 1
    const siblingMaxOrder = await this.prisma.sms_serviceCategories.aggregate({
      where: {
        organizationId,
        parentCategoryId: dto.parentCategoryId || null,
        deletedAt: null,
      },
      _max: {
        displayOrder: true,
      },
    });
    const nextOrder = (siblingMaxOrder._max.displayOrder ?? -1) + 1;

    const created = await this.prisma.sms_serviceCategories.create({
      data: {
        organizationId,
        parentCategoryId: dto.parentCategoryId || null,
        name: dto.name.trim(),
        slug: targetSlug,
        description: dto.description?.trim() || null,
        iconKey: dto.iconKey?.trim() || null,
        displayOrder: nextOrder,
        status: dto.status || 'active',
        createdById: user.id,
      },
      include: {
        parent: { select: { id: true, name: true, slug: true } },
      },
    });

    return created;
  }

  /**
   * 4. Update category details
   */
  async updateCategory(
    id: string,
    organizationId: string,
    dto: UpdateServiceCategoryDto,
    _user: AuthenticatedUser,
  ) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: { id, organizationId, deletedAt: null },
    });

    if (!category) {
      throw new NotFoundException('Service category not found or access denied');
    }

    // If slug is being updated, verify uniqueness
    let targetSlug = category.slug;
    if (dto.slug && dto.slug.trim() !== category.slug) {
      targetSlug = slugify(dto.slug);
      const duplicateSlug = await this.prisma.sms_serviceCategories.findFirst({
        where: {
          organizationId,
          slug: targetSlug,
          id: { not: id },
          deletedAt: null,
        },
      });

      if (duplicateSlug) {
        throw new ConflictException({
          code: 'DUPLICATE_CATEGORY_SLUG',
          message: `Category slug "${targetSlug}" already exists in your salon.`,
        });
      }
    }

    // Validate parent hierarchy if parentCategoryId is updated
    let newParentId = category.parentCategoryId;
    if (dto.parentCategoryId !== undefined) {
      if (dto.parentCategoryId === id) {
        throw new BadRequestException('A category cannot be its own parent');
      }

      if (dto.parentCategoryId) {
        const parent = await this.prisma.sms_serviceCategories.findFirst({
          where: {
            id: dto.parentCategoryId,
            organizationId,
            deletedAt: null,
          },
        });

        if (!parent) {
          throw new NotFoundException('Specified parent category does not exist');
        }

        if (parent.parentCategoryId) {
          throw new BadRequestException(
            'Cannot nest a subcategory under another subcategory. Maximum depth is 2 levels.',
          );
        }

        // Check if this category currently has children (cannot convert a parent with children into a subcategory)
        const childCount = await this.prisma.sms_serviceCategories.count({
          where: { parentCategoryId: id, deletedAt: null },
        });

        if (childCount > 0) {
          throw new BadRequestException(
            'Cannot convert a category that has subcategories into a subcategory itself.',
          );
        }

        newParentId = dto.parentCategoryId;
      } else {
        newParentId = null;
      }
    }

    const updated = await this.prisma.sms_serviceCategories.update({
      where: { id },
      data: {
        name: dto.name ? dto.name.trim() : category.name,
        slug: targetSlug,
        description:
          dto.description !== undefined ? dto.description : category.description,
        iconKey: dto.iconKey !== undefined ? dto.iconKey : category.iconKey,
        parentCategoryId: newParentId,
        status: dto.status || category.status,
      },
      include: {
        parent: { select: { id: true, name: true, slug: true } },
      },
    });

    return updated;
  }

  /**
   * 5. Toggle Category Status (Active/Inactive)
   */
  async updateCategoryStatus(
    id: string,
    organizationId: string,
    status: sms_activeInactive,
    _user: AuthenticatedUser,
  ) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: { id, organizationId, deletedAt: null },
      include: {
        children: { where: { deletedAt: null }, select: { id: true } },
      },
    });

    if (!category) {
      throw new NotFoundException('Category not found');
    }

    const updated = await this.prisma.sms_serviceCategories.update({
      where: { id },
      data: { status },
    });

    // If deactivating, calculate affected services count (category + its children)
    let affectedServicesCount = 0;
    if (status === 'inactive') {
      const categoryIds = [id, ...category.children.map((c) => c.id)];
      affectedServicesCount = await this.prisma.sms_services.count({
        where: {
          categoryId: { in: categoryIds },
          deletedAt: null,
          status: 'active',
        },
      });
    }

    return {
      category: updated,
      affectedServicesCount,
      message:
        status === 'inactive'
          ? `Category "${category.name}" deactivated. ${affectedServicesCount} active service(s) hidden from portal navigation.`
          : `Category "${category.name}" activated successfully.`,
    };
  }

  /**
   * 6. Delete Category (Soft Delete with strict safeguards)
   */
  async deleteCategory(
    id: string,
    organizationId: string,
    _user: AuthenticatedUser,
  ) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: { id, organizationId, deletedAt: null },
    });

    if (!category) {
      throw new NotFoundException('Category not found');
    }

    // Safeguard 1: Block if active services are attached (Module 11)
    const servicesCount = await this.prisma.sms_services.count({
      where: { categoryId: id, deletedAt: null },
    });

    if (servicesCount > 0) {
      throw new ConflictException({
        code: 'CATEGORY_HAS_SERVICES',
        message: `Cannot delete category "${category.name}" because it has ${servicesCount} service(s) attached. Deactivation is suggested instead.`,
        servicesCount,
      });
    }

    // Safeguard 2: Block if child subcategories exist
    const subcategoriesCount = await this.prisma.sms_serviceCategories.count({
      where: { parentCategoryId: id, deletedAt: null },
    });

    if (subcategoriesCount > 0) {
      throw new ConflictException({
        code: 'CATEGORY_HAS_SUBCATEGORIES',
        message: `Cannot delete category "${category.name}" because it has ${subcategoriesCount} subcategory(ies). Please delete or reassign subcategories first.`,
        subcategoriesCount,
      });
    }

    // Execute soft delete
    await this.prisma.sms_serviceCategories.update({
      where: { id },
      data: { deletedAt: new Date() },
    });

    return {
      success: true,
      message: `Category "${category.name}" deleted successfully`,
    };
  }

  /**
   * 7. Global Category Reordering (Transactional)
   */
  async reorderCategories(
    organizationId: string,
    dto: ReorderCategoriesDto,
    _user: AuthenticatedUser,
  ) {
    if (!dto.items || dto.items.length === 0) {
      return { success: true, count: 0 };
    }

    const itemIds = dto.items.map((i) => i.id);

    // Verify all category IDs belong to this organization
    const count = await this.prisma.sms_serviceCategories.count({
      where: {
        id: { in: itemIds },
        organizationId,
        deletedAt: null,
      },
    });

    if (count !== itemIds.length) {
      throw new BadRequestException('One or more categories do not exist in this organization');
    }

    await this.prisma.$transaction(
      dto.items.map((item) =>
        this.prisma.sms_serviceCategories.update({
          where: { id: item.id },
          data: { displayOrder: item.displayOrder },
        }),
      ),
    );

    return {
      success: true,
      message: 'Category display order updated successfully',
      updatedCount: dto.items.length,
    };
  }

  /**
   * 8. Check Slug Availability and Suggest Next
   */
  async checkSlugAvailability(
    organizationId: string,
    rawSlug: string,
    excludeId?: string,
  ) {
    const slug = slugify(rawSlug);
    if (!slug) {
      return { isAvailable: false, slug: '', suggestedSlug: '' };
    }

    const existing = await this.prisma.sms_serviceCategories.findFirst({
      where: {
        organizationId,
        slug,
        id: excludeId ? { not: excludeId } : undefined,
        deletedAt: null,
      },
    });

    if (!existing) {
      return { isAvailable: true, slug, suggestedSlug: slug };
    }

    // Suggest next available slug
    let counter = 1;
    let candidate = `${slug}-${counter}`;
    while (true) {
      const match = await this.prisma.sms_serviceCategories.findFirst({
        where: {
          organizationId,
          slug: candidate,
          deletedAt: null,
        },
      });
      if (!match) break;
      counter++;
      candidate = `${slug}-${counter}`;
    }

    return {
      isAvailable: false,
      slug,
      suggestedSlug: candidate,
    };
  }

  /**
   * 9. Get Branch Settings for a Category
   */
  async getBranchSettings(
    categoryId: string,
    branchId: string,
    organizationId: string,
  ) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: { id: categoryId, organizationId, deletedAt: null },
    });
    if (!category) throw new NotFoundException('Category not found');

    const branch = await this.prisma.sms_branches.findFirst({
      where: { id: branchId, organizationId, deletedAt: null },
    });
    if (!branch) throw new NotFoundException('Branch not found in this organization');

    const setting = await this.prisma.sms_serviceCategoryBranchSettings.findUnique({
      where: {
        categoryId_branchId: {
          categoryId,
          branchId,
        },
      },
    });

    if (setting) {
      return {
        ...setting,
        isInherited: false,
      };
    }

    return {
      id: null,
      categoryId,
      branchId,
      isVisible: category.status === 'active',
      branchDisplayOrder: null,
      isInherited: true,
    };
  }

  /**
   * 10. Update Branch Settings (Visibility & Localized Display Order)
   * With non-blocking impact warning for active staff assignments (Module 06).
   */
  async updateBranchSettings(
    categoryId: string,
    branchId: string,
    organizationId: string,
    dto: UpdateBranchCategorySettingsDto,
    _user: AuthenticatedUser,
  ) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: { id: categoryId, organizationId, deletedAt: null },
    });
    if (!category) throw new NotFoundException('Category not found');

    const branch = await this.prisma.sms_branches.findFirst({
      where: { id: branchId, organizationId, deletedAt: null },
    });
    if (!branch) throw new NotFoundException('Branch not found in this salon');

    const setting = await this.prisma.sms_serviceCategoryBranchSettings.upsert({
      where: {
        categoryId_branchId: { categoryId, branchId },
      },
      create: {
        categoryId,
        branchId,
        isVisible: dto.isVisible !== undefined ? dto.isVisible : true,
        branchDisplayOrder: dto.branchDisplayOrder !== undefined ? dto.branchDisplayOrder : null,
      },
      update: {
        ...(dto.isVisible !== undefined ? { isVisible: dto.isVisible } : {}),
        ...(dto.branchDisplayOrder !== undefined
          ? { branchDisplayOrder: dto.branchDisplayOrder }
          : {}),
      },
    });

    // Check staff assignments warning if hiding category at this branch
    let warning: any = null;
    if (dto.isVisible === false) {
      // Find services under this category
      const services = await this.prisma.sms_services.findMany({
        where: { categoryId, deletedAt: null },
        select: { id: true, name: true },
      });

      if (services.length > 0) {
        const serviceIds = services.map((s) => s.id);
        // Find staff assignments for these services
        const staffServices = await this.prisma.sms_staffServices.findMany({
          where: {
            serviceId: { in: serviceIds },
            isActive: true,
            staff: {
              organizationId,
              deletedAt: null,
              OR: [
                { homeBranchId: branchId },
                { staffBranchAssignments: { some: { branchId } } },
              ],
            },
          },
          include: {
            staff: {
              select: { id: true, fullName: true, employeeCode: true },
            },
            service: { select: { id: true, name: true } },
          },
        });

        if (staffServices.length > 0) {
          const uniqueStaffMap = new Map<string, string>();
          for (const ss of staffServices) {
            uniqueStaffMap.set(ss.staff.id, ss.staff.fullName);
          }

          warning = {
            code: 'ACTIVE_STAFF_ASSIGNMENTS',
            message: `Category "${category.name}" is now hidden at branch "${branch.name}". Note: ${uniqueStaffMap.size} staff member(s) have active assignments for services in this category at this location.`,
            affectedStaffCount: uniqueStaffMap.size,
            affectedServicesCount: services.length,
            affectedStaff: Array.from(uniqueStaffMap.entries()).map(([id, name]) => ({
              id,
              name,
            })),
          };
        }
      }
    }

    return {
      settings: {
        ...setting,
        isInherited: false,
      },
      warning,
      message: `Branch settings updated for "${category.name}" at "${branch.name}"`,
    };
  }

  /**
   * 11. Upload Category Media Asset (Thumbnail, Banner, or Custom Icon)
   */
  async uploadCategoryMedia(
    categoryId: string,
    organizationId: string,
    file: Express.Multer.File,
    dto: CreateCategoryMediaDto,
    user: AuthenticatedUser,
  ) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: { id: categoryId, organizationId, deletedAt: null },
    });
    if (!category) throw new NotFoundException('Category not found');

    let mediaUrl: string;

    if (file && file.buffer) {
      // Inspect image dimensions
      const dimensions = getImageDimensions(file.buffer);
      if (dimensions) {
        // PDF Requirement: Image doesn't meet minimum resolution for its placement type -> blocked
        if (dto.mediaType === 'thumbnail') {
          const MIN_THUMBNAIL_WIDTH = 400;
          const MIN_THUMBNAIL_HEIGHT = 400;
          if (
            dimensions.width < MIN_THUMBNAIL_WIDTH ||
            dimensions.height < MIN_THUMBNAIL_HEIGHT
          ) {
            throw new BadRequestException({
              code: 'RESOLUTION_TOO_LOW',
              message: `Thumbnail image must be at least ${MIN_THUMBNAIL_WIDTH}x${MIN_THUMBNAIL_HEIGHT}px (Received: ${dimensions.width}x${dimensions.height}px)`,
              dimensions,
            });
          }
        } else if (dto.mediaType === 'banner') {
          const MIN_BANNER_WIDTH = 1200;
          const MIN_BANNER_HEIGHT = 400;
          if (
            dimensions.width < MIN_BANNER_WIDTH ||
            dimensions.height < MIN_BANNER_HEIGHT
          ) {
            throw new BadRequestException({
              code: 'RESOLUTION_TOO_LOW',
              message: `Banner image must be at least ${MIN_BANNER_WIDTH}x${MIN_BANNER_HEIGHT}px (Received: ${dimensions.width}x${dimensions.height}px)`,
              dimensions,
            });
          }
        }
      }

      // Upload via StorageService
      const uploaded = await this.storageService.uploadFile(
        file,
        StorageFolder.SERVICES,
      );
      mediaUrl = uploaded.url || uploaded.fileUrl;
    } else if (dto.mediaUrl) {
      mediaUrl = dto.mediaUrl;
    } else {
      throw new BadRequestException('No media image file or mediaUrl provided');
    }

    // Check if media of this type already exists for this category (Upsert behavior)
    const existingMedia = await this.prisma.sms_serviceCategoryMedia.findFirst({
      where: { categoryId, mediaType: dto.mediaType },
    });

    if (existingMedia) {
      const updatedMedia = await this.prisma.sms_serviceCategoryMedia.update({
        where: { id: existingMedia.id },
        data: {
          mediaUrl,
          altText: dto.altText !== undefined ? dto.altText.trim() : existingMedia.altText,
          displayOrder: dto.displayOrder ?? existingMedia.displayOrder,
        },
      });
      return updatedMedia;
    }

    // Compute display order if not specified
    let displayOrder = dto.displayOrder ?? 0;
    if (dto.displayOrder === undefined) {
      const maxMediaOrder = await this.prisma.sms_serviceCategoryMedia.aggregate({
        where: { categoryId, mediaType: dto.mediaType },
        _max: { displayOrder: true },
      });
      displayOrder = (maxMediaOrder._max.displayOrder ?? -1) + 1;
    }

    const mediaRecord = await this.prisma.sms_serviceCategoryMedia.create({
      data: {
        categoryId,
        mediaType: dto.mediaType,
        mediaUrl,
        altText: dto.altText?.trim() || `${category.name} ${dto.mediaType}`,
        displayOrder,
        uploadedById: user.id,
      },
    });

    return mediaRecord;
  }

  /**
   * 12. Update Category Media Metadata (Alt Text / Display Order)
   */
  async updateCategoryMedia(
    mediaId: string,
    categoryId: string,
    organizationId: string,
    dto: UpdateCategoryMediaDto,
    _user: AuthenticatedUser,
  ) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: { id: categoryId, organizationId, deletedAt: null },
    });
    if (!category) throw new NotFoundException('Category not found');

    const media = await this.prisma.sms_serviceCategoryMedia.findFirst({
      where: { id: mediaId, categoryId },
    });
    if (!media) throw new NotFoundException('Media record not found');

    const updated = await this.prisma.sms_serviceCategoryMedia.update({
      where: { id: mediaId },
      data: {
        ...(dto.altText !== undefined ? { altText: dto.altText } : {}),
        ...(dto.displayOrder !== undefined
          ? { displayOrder: dto.displayOrder }
          : {}),
      },
    });

    return updated;
  }

  /**
   * 13. Delete Category Media
   */
  async deleteCategoryMedia(
    mediaId: string,
    categoryId: string,
    organizationId: string,
    _user: AuthenticatedUser,
  ) {
    const category = await this.prisma.sms_serviceCategories.findFirst({
      where: { id: categoryId, organizationId, deletedAt: null },
    });
    if (!category) throw new NotFoundException('Category not found');

    const media = await this.prisma.sms_serviceCategoryMedia.findFirst({
      where: { id: mediaId, categoryId },
    });
    if (!media) throw new NotFoundException('Media record not found');

    // Extract storage key if possible and delete from storage
    try {
      const urlParts = media.mediaUrl.split('/');
      const keyCandidate = urlParts.slice(-2).join('/');
      if (keyCandidate) {
        await this.storageService.deleteFile(keyCandidate);
      }
    } catch (e) {
      this.logger.warn(`Could not clean up file from storage: ${e.message}`);
    }

    await this.prisma.sms_serviceCategoryMedia.delete({
      where: { id: mediaId },
    });

    return {
      success: true,
      message: 'Category media asset deleted successfully',
    };
  }
}
