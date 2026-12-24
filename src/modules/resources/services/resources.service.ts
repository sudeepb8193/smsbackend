import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_resourceMaintenanceLogs_maintenanceType,
  sms_resourceMaintenanceLogs_status,
  sms_resources_status,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { AppointmentConflictAdapter } from '../adapters/appointment-conflict.adapter';
import {
  BulkCreateResourcesDto,
  CreateResourceDto,
  QueryResourceDto,
  UpdateResourceDto,
  UpdateResourceStatusDto,
} from '../dto/resource.dto';
import { ResourceAccessHelper } from '../utils/resource-access.util';

@Injectable()
export class ResourcesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointmentConflictAdapter: AppointmentConflictAdapter,
    @Optional()
    private readonly permissionResolver?: EffectivePermissionResolverService,
  ) {}

  private buildBranchFilter(
    branchId: string | undefined,
    scope: { isAllBranches: boolean; allowedBranchIds: string[] | null },
  ): Prisma.sms_resourcesWhereInput['branchId'] {
    if (branchId) {
      return branchId;
    }
    if (!scope.isAllBranches && scope.allowedBranchIds) {
      return { in: scope.allowedBranchIds };
    }
    return undefined;
  }

  async listResources(
    organizationId: string,
    query: QueryResourceDto,
    user: AuthenticatedUser,
  ) {
    const scope = await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.view',
      query.branchId,
    );

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const baseScopeWhere: Prisma.sms_resourcesWhereInput = {
      organizationId,
      deletedAt: null,
    };
    const branchFilter = this.buildBranchFilter(query.branchId, scope);
    if (branchFilter !== undefined) {
      baseScopeWhere.branchId = branchFilter;
    }

    const where: Prisma.sms_resourcesWhereInput = {
      ...baseScopeWhere,
    };

    if (query.resourceTypeId) {
      where.resourceTypeId = query.resourceTypeId;
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.search && query.search.trim()) {
      const term = query.search.trim();
      where.OR = [
        { label: { contains: term, mode: 'insensitive' } },
        { notes: { contains: term, mode: 'insensitive' } },
        { resourceType: { name: { contains: term, mode: 'insensitive' } } },
      ];
    }

    const [items, total, countsByTypeRaw, countsByStatusRaw] = await Promise.all([
      this.prisma.sms_resources.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ status: 'asc' }, { label: 'asc' }],
        select: {
          id: true,
          organizationId: true,
          branchId: true,
          resourceTypeId: true,
          label: true,
          capacity: true,
          status: true,
          notes: true,
          createdAt: true,
          updatedAt: true,
          branch: {
            select: { id: true, name: true, code: true, status: true },
          },
          resourceType: {
            select: {
              id: true,
              name: true,
              category: true,
              iconKey: true,
              status: true,
            },
          },
          _count: {
            select: {
              resourceBlockedTime: true,
              resourceMaintenanceLogs: true,
            },
          },
        },
      }),
      this.prisma.sms_resources.count({ where }),
      this.prisma.sms_resources.groupBy({
        by: ['resourceTypeId'],
        where: baseScopeWhere,
        _count: { id: true },
      }),
      this.prisma.sms_resources.groupBy({
        by: ['status'],
        where: baseScopeWhere,
        _count: { id: true },
      }),
    ]);

    const resourceIds = items.map((i) => i.id);
    const activeMaintenanceCounts =
      resourceIds.length > 0
        ? await this.prisma.sms_resourceMaintenanceLogs.groupBy({
            by: ['resourceId'],
            where: {
              resourceId: { in: resourceIds },
              status: { in: ['open', 'in_progress'] },
            },
            _count: { id: true },
          })
        : [];

    const activeMaintMap = new Map<string, number>();
    for (const row of activeMaintenanceCounts) {
      activeMaintMap.set(row.resourceId, row._count.id);
    }

    const mappedItems = items.map((r) => ({
      ...r,
      activeMaintenanceCount: activeMaintMap.get(r.id) || 0,
      blockCount: r._count.resourceBlockedTime,
      maintenanceCount: r._count.resourceMaintenanceLogs,
    }));

    const statusSummary = {
      active: 0,
      under_maintenance: 0,
      retired: 0,
      total: 0,
    };
    for (const row of countsByStatusRaw) {
      statusSummary[row.status] = row._count.id;
      statusSummary.total += row._count.id;
    }

    const paginated = createPaginatedResponse(mappedItems, total, page, limit);
    return {
      ...paginated,
      summary: statusSummary,
      countsByType: countsByTypeRaw.map((row) => ({
        resourceTypeId: row.resourceTypeId,
        count: row._count.id,
      })),
    };
  }

  async getResourceById(
    organizationId: string,
    id: string,
    user: AuthenticatedUser,
  ) {
    const resource = await this.prisma.sms_resources.findFirst({
      where: { id, organizationId, deletedAt: null },
      select: {
        id: true,
        organizationId: true,
        branchId: true,
        resourceTypeId: true,
        label: true,
        capacity: true,
        status: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
        createdBy: {
          select: { id: true, displayName: true, email: true },
        },
        branch: {
          select: { id: true, name: true, code: true, status: true },
        },
        resourceType: {
          select: {
            id: true,
            name: true,
            category: true,
            iconKey: true,
            status: true,
            description: true,
          },
        },
      },
    });

    if (!resource) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Resource not found in this organization.',
      });
    }

    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.view',
      resource.branchId,
    );

    const [maintenanceLogs, blockedTimes, totalMaintenanceCost] = await Promise.all([
      this.prisma.sms_resourceMaintenanceLogs.findMany({
        where: { resourceId: id },
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        take: 10,
        select: {
          id: true,
          maintenanceType: true,
          reportedIssue: true,
          startDate: true,
          endDate: true,
          costAmount: true,
          vendorName: true,
          status: true,
          createdAt: true,
          createdBy: { select: { id: true, displayName: true } },
        },
      }),
      this.prisma.sms_resourceBlockedTime.findMany({
        where: { resourceId: id },
        orderBy: [{ blockDate: 'desc' }, { startTime: 'asc' }],
        take: 10,
        select: {
          id: true,
          blockDate: true,
          startTime: true,
          endTime: true,
          reasonCategory: true,
          note: true,
          isRecurring: true,
          recurrenceEndDate: true,
        },
      }),
      this.prisma.sms_resourceMaintenanceLogs.aggregate({
        where: { resourceId: id },
        _sum: { costAmount: true },
      }),
    ]);

    return {
      ...resource,
      maintenanceLogs,
      blockedTimes,
      totalMaintenanceCost: Number(totalMaintenanceCost._sum.costAmount || 0),
    };
  }

  private async validateLabelAvailable(
    branchId: string,
    label: string,
    excludeId?: string,
  ): Promise<void> {
    const existing = await this.prisma.sms_resources.findFirst({
      where: {
        branchId,
        label: { equals: label, mode: 'insensitive' },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true, label: true, deletedAt: true },
    });

    if (existing) {
      if (existing.deletedAt) {
        throw new ConflictException({
          code: 'ARCHIVED_RESOURCE_LABEL_CONFLICT',
          message: `A previously deleted resource in this branch already reserves the label "${label}". Please choose a different label.`,
        });
      }
      throw new ConflictException({
        code: 'DUPLICATE_RESOURCE_LABEL',
        message: `A resource with label "${label}" already exists in this branch.`,
      });
    }
  }

  async createResource(
    organizationId: string,
    dto: CreateResourceDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.create',
      dto.branchId,
    );

    const resourceType = await this.prisma.sms_resourceTypes.findFirst({
      where: { id: dto.resourceTypeId, organizationId },
      select: { id: true, name: true, status: true },
    });

    if (!resourceType) {
      throw new NotFoundException({
        code: 'INVALID_RESOURCE_TYPE',
        message: 'Resource type does not exist in this organization.',
      });
    }

    if (resourceType.status !== sms_activeInactive.active) {
      throw new BadRequestException({
        code: 'INACTIVE_RESOURCE_TYPE',
        message: `Resource type "${resourceType.name}" is inactive and cannot be used for new resources.`,
      });
    }

    const capacity = dto.capacity ?? 1;
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new BadRequestException({
        code: 'INVALID_CAPACITY',
        message: 'Capacity must be a positive integer.',
      });
    }

    const trimmedLabel = dto.label.trim();
    await this.validateLabelAvailable(dto.branchId, trimmedLabel);

    const created = await this.prisma.sms_resources.create({
      data: {
        organizationId,
        branchId: dto.branchId,
        resourceTypeId: dto.resourceTypeId,
        label: trimmedLabel,
        capacity,
        status: dto.status || sms_resources_status.active,
        notes: dto.notes?.trim() || null,
        createdById: user.id,
      },
      select: {
        id: true,
        organizationId: true,
        branchId: true,
        resourceTypeId: true,
        label: true,
        capacity: true,
        status: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
        branch: { select: { id: true, name: true, code: true } },
        resourceType: {
          select: { id: true, name: true, category: true, iconKey: true, status: true },
        },
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_CREATED',
      null,
      created,
      ipAddress,
    );

    return created;
  }

  async bulkCreateResources(
    organizationId: string,
    dto: BulkCreateResourcesDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.create',
      dto.branchId,
    );

    const resourceType = await this.prisma.sms_resourceTypes.findFirst({
      where: { id: dto.resourceTypeId, organizationId },
      select: { id: true, name: true, status: true },
    });

    if (!resourceType) {
      throw new NotFoundException({
        code: 'INVALID_RESOURCE_TYPE',
        message: 'Resource type does not exist in this organization.',
      });
    }

    if (resourceType.status !== sms_activeInactive.active) {
      throw new BadRequestException({
        code: 'INACTIVE_RESOURCE_TYPE',
        message: `Resource type "${resourceType.name}" is inactive and cannot be used for bulk creation.`,
      });
    }

    const startNum = dto.startNumber ?? 1;
    const capacity = dto.capacity ?? 1;
    const prefix = dto.startingLabel.trim();

    if (!prefix) {
      throw new BadRequestException({
        code: 'INVALID_LABEL',
        message: 'Starting label prefix is required.',
      });
    }

    const generatedLabels: string[] = [];
    for (let i = 0; i < dto.quantity; i++) {
      const label = `${prefix} ${startNum + i}`;
      if (label.length > 80) {
        throw new BadRequestException({
          code: 'LABEL_TOO_LONG',
          message: `Generated label "${label}" exceeds 80 characters.`,
        });
      }
      generatedLabels.push(label);
    }

    const createdResources = await this.prisma.$transaction(async (tx) => {
      const existingInBranch = await tx.sms_resources.findMany({
        where: { branchId: dto.branchId },
        select: { label: true, deletedAt: true },
      });

      const existingMap = new Map(
        existingInBranch.map((r) => [r.label.trim().toLowerCase(), r]),
      );

      const conflicts: string[] = [];
      for (const lbl of generatedLabels) {
        if (existingMap.has(lbl.toLowerCase())) {
          conflicts.push(lbl);
        }
      }

      if (conflicts.length > 0) {
        throw new ConflictException({
          code: 'BULK_DUPLICATE_LABELS',
          message: `Bulk creation blocked because the following labels already exist in this branch: ${conflicts.join(', ')}`,
          conflictingLabels: conflicts,
        });
      }

      const records: any[] = [];
      for (const label of generatedLabels) {
        const record = await tx.sms_resources.create({
          data: {
            organizationId,
            branchId: dto.branchId,
            resourceTypeId: dto.resourceTypeId,
            label,
            capacity,
            status: sms_resources_status.active,
            notes: dto.notes?.trim() || null,
            createdById: user.id,
          },
          select: {
            id: true,
            organizationId: true,
            branchId: true,
            resourceTypeId: true,
            label: true,
            capacity: true,
            status: true,
            notes: true,
            createdAt: true,
            branch: { select: { id: true, name: true, code: true } },
            resourceType: {
              select: { id: true, name: true, category: true, iconKey: true },
            },
          },
        });
        records.push(record);
      }

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        user.id,
        'RESOURCE_BULK_CREATED',
        null,
        {
          branchId: dto.branchId,
          resourceTypeId: dto.resourceTypeId,
          count: records.length,
          labels: generatedLabels,
        },
        ipAddress,
      );

      return records;
    });

    return {
      count: createdResources.length,
      items: createdResources,
      message: `${createdResources.length} resource(s) created successfully.`,
    };
  }

  async updateResource(
    organizationId: string,
    id: string,
    dto: UpdateResourceDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.sms_resources.findFirst({
      where: { id, organizationId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Resource not found in this organization.',
      });
    }

    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.edit',
      existing.branchId,
    );

    if (existing.status === sms_resources_status.retired) {
      throw new BadRequestException({
        code: 'RESOURCE_ALREADY_RETIRED',
        message: 'Retired resources are read-only and cannot be edited.',
      });
    }

    if (dto.resourceTypeId && dto.resourceTypeId !== existing.resourceTypeId) {
      const rt = await this.prisma.sms_resourceTypes.findFirst({
        where: { id: dto.resourceTypeId, organizationId },
        select: { id: true, name: true, status: true },
      });
      if (!rt) {
        throw new NotFoundException({
          code: 'INVALID_RESOURCE_TYPE',
          message: 'Resource type does not exist in this organization.',
        });
      }
      if (rt.status !== sms_activeInactive.active) {
        throw new BadRequestException({
          code: 'INACTIVE_RESOURCE_TYPE',
          message: `Resource type "${rt.name}" is inactive and cannot be assigned.`,
        });
      }
    }

    if (dto.capacity !== undefined && (!Number.isInteger(dto.capacity) || dto.capacity < 1)) {
      throw new BadRequestException({
        code: 'INVALID_CAPACITY',
        message: 'Capacity must be a positive integer.',
      });
    }

    if (dto.label !== undefined) {
      await this.validateLabelAvailable(existing.branchId, dto.label.trim(), id);
    }

    const updated = await this.prisma.sms_resources.update({
      where: { id },
      data: {
        ...(dto.resourceTypeId !== undefined ? { resourceTypeId: dto.resourceTypeId } : {}),
        ...(dto.label !== undefined ? { label: dto.label.trim() } : {}),
        ...(dto.capacity !== undefined ? { capacity: dto.capacity } : {}),
        ...(dto.notes !== undefined
          ? { notes: dto.notes ? dto.notes.trim() : null }
          : {}),
      },
      select: {
        id: true,
        organizationId: true,
        branchId: true,
        resourceTypeId: true,
        label: true,
        capacity: true,
        status: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
        branch: { select: { id: true, name: true, code: true } },
        resourceType: {
          select: { id: true, name: true, category: true, iconKey: true, status: true },
        },
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_UPDATED',
      existing,
      updated,
      ipAddress,
    );

    return updated;
  }

  async updateResourceStatus(
    organizationId: string,
    id: string,
    dto: UpdateResourceStatusDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.sms_resources.findFirst({
      where: { id, organizationId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Resource not found in this organization.',
      });
    }

    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.edit',
      existing.branchId,
    );

    if (
      existing.status === sms_resources_status.retired &&
      dto.status !== sms_resources_status.retired
    ) {
      throw new BadRequestException({
        code: 'RESOURCE_ALREADY_RETIRED',
        message: 'Retired is the permanent end-state for a resource and cannot be reversed.',
      });
    }

    if (dto.status === sms_resources_status.retired) {
      const futureAppointments =
        await this.appointmentConflictAdapter.findConflictingAppointmentsForResource({
          organizationId,
          branchId: existing.branchId,
          resourceId: id,
          futureOnly: true,
        });

      if (futureAppointments.length > 0) {
        throw new ConflictException({
          code: 'RETIREMENT_BLOCKED_BY_APPOINTMENTS',
          message: `Cannot retire "${existing.label}" while ${futureAppointments.length} future appointment(s) are assigned. Reassign those appointments first.`,
          affectedAppointments: futureAppointments,
        });
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.sms_resources.update({
        where: { id },
        data: { status: dto.status },
        select: {
          id: true,
          organizationId: true,
          branchId: true,
          resourceTypeId: true,
          label: true,
          capacity: true,
          status: true,
          notes: true,
          updatedAt: true,
          branch: { select: { id: true, name: true, code: true } },
          resourceType: {
            select: { id: true, name: true, category: true, iconKey: true },
          },
        },
      });

      let maintenanceLog: any = null;
      let flaggedAppointments: any[] = [];
      if (dto.status === sms_resources_status.under_maintenance) {
        if (dto.createMaintenanceLog) {
          const today = new Date();
          today.setUTCHours(0, 0, 0, 0);
          maintenanceLog = await tx.sms_resourceMaintenanceLogs.create({
            data: {
              resourceId: id,
              maintenanceType: sms_resourceMaintenanceLogs_maintenanceType.breakdown,
              reportedIssue: dto.reportedIssue?.trim() || 'Marked under maintenance',
              startDate: today,
              status: sms_resourceMaintenanceLogs_status.open,
              createdById: user.id,
            },
          });
        }
        if (typeof this.appointmentConflictAdapter.flagAffectedBookingsForMaintenanceInTx === 'function') {
          flaggedAppointments =
            await this.appointmentConflictAdapter.flagAffectedBookingsForMaintenanceInTx(
              tx,
              {
                organizationId,
                branchId: existing.branchId,
                resourceId: id,
              },
            );
        }
      }

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        user.id,
        dto.status === sms_resources_status.retired
          ? 'RESOURCE_RETIRED'
          : 'RESOURCE_STATUS_CHANGED',
        { id: existing.id, status: existing.status },
        {
          id: updated.id,
          status: updated.status,
          maintenanceLogId: maintenanceLog?.id || null,
          flaggedAppointmentsCount: flaggedAppointments.length,
        },
        ipAddress,
      );

      return {
        resource: updated,
        maintenanceLog,
        flaggedAppointmentsCount: flaggedAppointments.length,
        flaggedAppointments,
      };
    });

    return result;
  }

  async deleteResource(
    organizationId: string,
    id: string,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.sms_resources.findFirst({
      where: { id, organizationId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Resource not found in this organization.',
      });
    }

    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.delete',
      existing.branchId,
    );

    const [hasBookings, activeMaintenanceCount] = await Promise.all([
      this.appointmentConflictAdapter.hasHistoricalBookings(organizationId, id),
      this.prisma.sms_resourceMaintenanceLogs.count({
        where: {
          resourceId: id,
          status: {
            in: [
              sms_resourceMaintenanceLogs_status.open,
              sms_resourceMaintenanceLogs_status.in_progress,
            ],
          },
        },
      }),
    ]);

    if (hasBookings || activeMaintenanceCount > 0) {
      throw new ConflictException({
        code: 'RESOURCE_DELETE_BLOCKED',
        message: hasBookings
          ? 'This resource has historical booking records and cannot be deleted. Set its status to Retired instead.'
          : 'This resource has active maintenance records and cannot be deleted. Complete maintenance or set status to Retired instead.',
      });
    }

    const updated = await this.prisma.sms_resources.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        status: sms_resources_status.retired,
      },
      select: { id: true, label: true, deletedAt: true },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_DELETED',
      existing,
      updated,
      ipAddress,
    );

    return {
      deleted: true,
      id,
      message: `Resource "${existing.label}" deleted successfully.`,
    };
  }
}
