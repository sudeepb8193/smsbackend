import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, sms_activeInactive } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import {
  CreateResourceTypeDto,
  QueryResourceTypeDto,
  UpdateResourceTypeDto,
} from '../dto/resource-type.dto';
import { ResourceAccessHelper } from '../utils/resource-access.util';

@Injectable()
export class ResourceTypesService {
  constructor(private readonly prisma: PrismaService) {}

  async listResourceTypes(organizationId: string, query: QueryResourceTypeDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const where: Prisma.sms_resourceTypesWhereInput = {
      organizationId,
    };

    if (query.category) {
      where.category = query.category;
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.search && query.search.trim()) {
      const term = query.search.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.sms_resourceTypes.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          organizationId: true,
          name: true,
          category: true,
          description: true,
          iconKey: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          _count: {
            select: {
              serviceRequiredResources: true,
            },
          },
        },
      }),
      this.prisma.sms_resourceTypes.count({ where }),
    ]);

    const typeIds = items.map((item) => item.id);
    const resourceCounts =
      typeIds.length > 0
        ? await this.prisma.sms_resources.groupBy({
            by: ['resourceTypeId'],
            where: {
              organizationId,
              deletedAt: null,
              resourceTypeId: { in: typeIds },
            },
            _count: { id: true },
          })
        : [];

    const countMap = new Map<string, number>();
    for (const row of resourceCounts) {
      countMap.set(row.resourceTypeId, row._count.id);
    }

    const mapped = items.map((item) => ({
      id: item.id,
      organizationId: item.organizationId,
      name: item.name,
      category: item.category,
      description: item.description,
      iconKey: item.iconKey,
      status: item.status,
      physicalResourceCount: countMap.get(item.id) || 0,
      serviceMappingCount: item._count.serviceRequiredResources,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));

    return createPaginatedResponse(mapped, total, page, limit);
  }

  async getResourceTypeById(organizationId: string, id: string) {
    const resourceType = await this.prisma.sms_resourceTypes.findFirst({
      where: { id, organizationId },
      select: {
        id: true,
        organizationId: true,
        name: true,
        category: true,
        description: true,
        iconKey: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: {
            serviceRequiredResources: true,
          },
        },
      },
    });

    if (!resourceType) {
      throw new NotFoundException({
        code: 'RESOURCE_TYPE_NOT_FOUND',
        message: 'Resource type not found in this organization.',
      });
    }

    const [physicalResources, serviceMappings] = await Promise.all([
      this.prisma.sms_resources.findMany({
        where: {
          organizationId,
          resourceTypeId: id,
          deletedAt: null,
        },
        select: {
          id: true,
          label: true,
          status: true,
          capacity: true,
          branchId: true,
          branch: { select: { id: true, name: true, code: true } },
        },
        orderBy: [{ branch: { name: 'asc' } }, { label: 'asc' }],
      }),
      this.prisma.sms_serviceRequiredResources.findMany({
        where: { resourceTypeId: id, service: { organizationId, deletedAt: null } },
        select: {
          id: true,
          quantityRequired: true,
          requirementLevel: true,
          service: { select: { id: true, name: true, status: true } },
        },
      }),
    ]);

    return {
      ...resourceType,
      physicalResourceCount: physicalResources.length,
      serviceMappingCount: resourceType._count.serviceRequiredResources,
      physicalResources,
      serviceMappings,
    };
  }

  async createResourceType(
    organizationId: string,
    dto: CreateResourceTypeDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    ResourceAccessHelper.assertCanManageResourceTypes(user);

    const normalizedName = dto.name.trim();
    const existing = await this.prisma.sms_resourceTypes.findFirst({
      where: {
        organizationId,
        name: { equals: normalizedName, mode: 'insensitive' },
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException({
        code: 'DUPLICATE_RESOURCE_TYPE',
        message: `A resource type named "${normalizedName}" already exists in this organization.`,
      });
    }

    const created = await this.prisma.sms_resourceTypes.create({
      data: {
        organizationId,
        name: normalizedName,
        category: dto.category,
        description: dto.description?.trim() || null,
        iconKey: dto.iconKey?.trim() || null,
        status: dto.status || sms_activeInactive.active,
      },
      select: {
        id: true,
        organizationId: true,
        name: true,
        category: true,
        description: true,
        iconKey: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_TYPE_CREATED',
      null,
      created,
      ipAddress,
    );

    return {
      ...created,
      physicalResourceCount: 0,
      serviceMappingCount: 0,
    };
  }

  async updateResourceType(
    organizationId: string,
    id: string,
    dto: UpdateResourceTypeDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    ResourceAccessHelper.assertCanManageResourceTypes(user);

    const existing = await this.prisma.sms_resourceTypes.findFirst({
      where: { id, organizationId },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_TYPE_NOT_FOUND',
        message: 'Resource type not found in this organization.',
      });
    }

    if (dto.name !== undefined) {
      const normalizedName = dto.name.trim();
      const duplicate = await this.prisma.sms_resourceTypes.findFirst({
        where: {
          organizationId,
          id: { not: id },
          name: { equals: normalizedName, mode: 'insensitive' },
        },
        select: { id: true },
      });

      if (duplicate) {
        throw new ConflictException({
          code: 'DUPLICATE_RESOURCE_TYPE',
          message: `A resource type named "${normalizedName}" already exists in this organization.`,
        });
      }
    }

    const updated = await this.prisma.sms_resourceTypes.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description ? dto.description.trim() : null }
          : {}),
        ...(dto.iconKey !== undefined
          ? { iconKey: dto.iconKey ? dto.iconKey.trim() : null }
          : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
      select: {
        id: true,
        organizationId: true,
        name: true,
        category: true,
        description: true,
        iconKey: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_TYPE_UPDATED',
      existing,
      updated,
      ipAddress,
    );

    const [physicalResourceCount, serviceMappingCount] = await Promise.all([
      this.prisma.sms_resources.count({
        where: { organizationId, resourceTypeId: id, deletedAt: null },
      }),
      this.prisma.sms_serviceRequiredResources.count({
        where: { resourceTypeId: id },
      }),
    ]);

    return {
      ...updated,
      physicalResourceCount,
      serviceMappingCount,
    };
  }

  async updateResourceTypeStatus(
    organizationId: string,
    id: string,
    status: sms_activeInactive,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    ResourceAccessHelper.assertCanManageResourceTypes(user);

    const existing = await this.prisma.sms_resourceTypes.findFirst({
      where: { id, organizationId },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_TYPE_NOT_FOUND',
        message: 'Resource type not found in this organization.',
      });
    }

    const updated = await this.prisma.sms_resourceTypes.update({
      where: { id },
      data: { status },
      select: {
        id: true,
        organizationId: true,
        name: true,
        category: true,
        description: true,
        iconKey: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      status === sms_activeInactive.inactive
        ? 'RESOURCE_TYPE_DEACTIVATED'
        : 'RESOURCE_TYPE_ACTIVATED',
      { id: existing.id, status: existing.status },
      { id: updated.id, status: updated.status },
      ipAddress,
    );

    return updated;
  }

  async deleteResourceType(
    organizationId: string,
    id: string,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    ResourceAccessHelper.assertCanManageResourceTypes(user);

    const existing = await this.prisma.sms_resourceTypes.findFirst({
      where: { id, organizationId },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_TYPE_NOT_FOUND',
        message: 'Resource type not found in this organization.',
      });
    }

    const [resourceCount, serviceMappingCount] = await Promise.all([
      this.prisma.sms_resources.count({
        where: { resourceTypeId: id },
      }),
      this.prisma.sms_serviceRequiredResources.count({
        where: { resourceTypeId: id },
      }),
    ]);

    if (resourceCount > 0 || serviceMappingCount > 0) {
      throw new ConflictException({
        code: 'RESOURCE_TYPE_IN_USE',
        message:
          'This resource type has physical resources or service mappings attached and cannot be deleted. Deactivate it instead so existing mappings remain intact.',
        physicalResourceCount: resourceCount,
        serviceMappingCount,
      });
    }

    await this.prisma.sms_resourceTypes.delete({ where: { id } });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_TYPE_DELETED',
      existing,
      null,
      ipAddress,
    );

    return {
      deleted: true,
      id,
      message: 'Resource type deleted successfully.',
    };
  }
}
