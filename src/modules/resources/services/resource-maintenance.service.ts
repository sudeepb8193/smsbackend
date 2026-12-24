import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  sms_resourceMaintenanceLogs_status,
  sms_resources_status,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { formatDate, parseDateOnly } from '../../staff-scheduling/utils/time-range.util';
import { AppointmentConflictAdapter } from '../adapters/appointment-conflict.adapter';
import {
  CreateMaintenanceLogDto,
  QueryMaintenanceLogDto,
  UpdateMaintenanceLogDto,
  UpdateMaintenanceStatusDto,
} from '../dto/resource-maintenance.dto';
import { ResourceAccessHelper } from '../utils/resource-access.util';

@Injectable()
export class ResourceMaintenanceService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly permissionResolver?: EffectivePermissionResolverService,
    @Optional()
    private readonly appointmentConflictAdapter?: AppointmentConflictAdapter,
  ) {}

  private serializeMaintenance(log: any) {
    return {
      id: log.id,
      resourceId: log.resourceId,
      resource: log.resource || null,
      maintenanceType: log.maintenanceType,
      reportedIssue: log.reportedIssue || null,
      startDate: formatDate(log.startDate),
      endDate: log.endDate ? formatDate(log.endDate) : null,
      costAmount: log.costAmount !== null && log.costAmount !== undefined ? Number(log.costAmount) : null,
      vendorName: log.vendorName || null,
      status: log.status,
      createdBy: log.createdBy || null,
      createdAt: log.createdAt,
      updatedAt: log.updatedAt,
    };
  }

  private validateDates(startDate: Date, endDate: Date | null): void {
    if (endDate && endDate < startDate) {
      throw new BadRequestException({
        code: 'INVALID_MAINTENANCE_DATES',
        message: 'Maintenance end date cannot be earlier than start date.',
      });
    }
  }

  async listMaintenanceLogs(
    organizationId: string,
    query: QueryMaintenanceLogDto,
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

    const resourceWhere: Prisma.sms_resourcesWhereInput = {
      organizationId,
      deletedAt: null,
    };
    if (query.branchId) {
      resourceWhere.branchId = query.branchId;
    } else if (!scope.isAllBranches && scope.allowedBranchIds) {
      resourceWhere.branchId = { in: scope.allowedBranchIds };
    }

    const where: Prisma.sms_resourceMaintenanceLogsWhereInput = {
      resource: resourceWhere,
    };

    if (query.resourceId) {
      where.resourceId = query.resourceId;
    }
    if (query.maintenanceType) {
      where.maintenanceType = query.maintenanceType;
    }
    if (query.status) {
      where.status = query.status;
    }
    if (query.startDate || query.endDate) {
      where.startDate = {
        ...(query.startDate ? { gte: parseDateOnly(query.startDate) } : {}),
        ...(query.endDate ? { lte: parseDateOnly(query.endDate) } : {}),
      };
    }
    if (query.search && query.search.trim()) {
      const term = query.search.trim();
      where.OR = [
        { reportedIssue: { contains: term, mode: 'insensitive' } },
        { vendorName: { contains: term, mode: 'insensitive' } },
        { resource: { label: { contains: term, mode: 'insensitive' } } },
      ];
    }

    const [items, total, costAggregate] = await Promise.all([
      this.prisma.sms_resourceMaintenanceLogs.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          resourceId: true,
          maintenanceType: true,
          reportedIssue: true,
          startDate: true,
          endDate: true,
          costAmount: true,
          vendorName: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          resource: {
            select: {
              id: true,
              label: true,
              status: true,
              branchId: true,
              branch: { select: { id: true, name: true, code: true } },
              resourceType: { select: { id: true, name: true, category: true, iconKey: true } },
            },
          },
          createdBy: { select: { id: true, displayName: true, email: true } },
        },
      }),
      this.prisma.sms_resourceMaintenanceLogs.count({ where }),
      this.prisma.sms_resourceMaintenanceLogs.aggregate({
        where,
        _sum: { costAmount: true },
      }),
    ]);

    const paginated = createPaginatedResponse(
      items.map((item) => this.serializeMaintenance(item)),
      total,
      page,
      limit,
    );

    return {
      ...paginated,
      totalCost: Number(costAggregate._sum.costAmount || 0),
    };
  }

  async getResourceMaintenanceHistory(
    organizationId: string,
    resourceId: string,
    query: QueryMaintenanceLogDto,
    user: AuthenticatedUser,
  ) {
    const resource = await this.prisma.sms_resources.findFirst({
      where: { id: resourceId, organizationId, deletedAt: null },
      select: { id: true, branchId: true, label: true, status: true },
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

    return this.listMaintenanceLogs(
      organizationId,
      { ...query, resourceId, branchId: resource.branchId },
      user,
    );
  }

  async getMaintenanceById(
    organizationId: string,
    id: string,
    user: AuthenticatedUser,
  ) {
    const log = await this.prisma.sms_resourceMaintenanceLogs.findFirst({
      where: {
        id,
        resource: { organizationId, deletedAt: null },
      },
      select: {
        id: true,
        resourceId: true,
        maintenanceType: true,
        reportedIssue: true,
        startDate: true,
        endDate: true,
        costAmount: true,
        vendorName: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        resource: {
          select: {
            id: true,
            label: true,
            status: true,
            branchId: true,
            branch: { select: { id: true, name: true, code: true } },
            resourceType: { select: { id: true, name: true, category: true } },
          },
        },
        createdBy: { select: { id: true, displayName: true, email: true } },
      },
    });

    if (!log) {
      throw new NotFoundException({
        code: 'MAINTENANCE_NOT_FOUND',
        message: 'Maintenance log not found in this organization.',
      });
    }

    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.view',
      log.resource.branchId,
    );

    return this.serializeMaintenance(log);
  }

  async createMaintenanceLog(
    organizationId: string,
    dto: CreateMaintenanceLogDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const resource = await this.prisma.sms_resources.findFirst({
      where: { id: dto.resourceId, organizationId, deletedAt: null },
      select: { id: true, label: true, branchId: true, status: true },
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
      'resource.create',
      resource.branchId,
    );

    if (resource.status === sms_resources_status.retired) {
      throw new BadRequestException({
        code: 'RESOURCE_ALREADY_RETIRED',
        message: 'Cannot log new maintenance for a retired resource.',
      });
    }

    const startDate = parseDateOnly(dto.startDate);
    const endDate = dto.endDate ? parseDateOnly(dto.endDate) : null;
    this.validateDates(startDate, endDate);

    if (dto.costAmount !== undefined && dto.costAmount !== null && dto.costAmount < 0) {
      throw new BadRequestException({
        code: 'INVALID_MAINTENANCE_COST',
        message: 'Maintenance cost must be a non-negative monetary value.',
      });
    }

    const nextStatus = dto.status || sms_resourceMaintenanceLogs_status.open;

    const result = await this.prisma.$transaction(async (tx) => {
      const created = await tx.sms_resourceMaintenanceLogs.create({
        data: {
          resourceId: dto.resourceId,
          maintenanceType: dto.maintenanceType,
          reportedIssue: dto.reportedIssue?.trim() || null,
          startDate,
          endDate,
          costAmount:
            dto.costAmount !== undefined && dto.costAmount !== null
              ? new Prisma.Decimal(dto.costAmount.toFixed(2))
              : null,
          vendorName: dto.vendorName?.trim() || null,
          status: nextStatus,
          createdById: user.id,
        },
        select: {
          id: true,
          resourceId: true,
          maintenanceType: true,
          reportedIssue: true,
          startDate: true,
          endDate: true,
          costAmount: true,
          vendorName: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          resource: {
            select: {
              id: true,
              label: true,
              status: true,
              branchId: true,
              branch: { select: { id: true, name: true, code: true } },
              resourceType: { select: { id: true, name: true, category: true } },
            },
          },
          createdBy: { select: { id: true, displayName: true } },
        },
      });

      let resourceStatusUpdatedTo: sms_resources_status | null = null;
      let flaggedAppointments: any[] = [];
      if (
        dto.setResourceUnderMaintenance &&
        nextStatus !== sms_resourceMaintenanceLogs_status.completed &&
        resource.status !== sms_resources_status.under_maintenance
      ) {
        await tx.sms_resources.update({
          where: { id: resource.id },
          data: { status: sms_resources_status.under_maintenance },
        });
        resourceStatusUpdatedTo = sms_resources_status.under_maintenance;
        created.resource.status = sms_resources_status.under_maintenance;
        if (this.appointmentConflictAdapter) {
          flaggedAppointments =
            await this.appointmentConflictAdapter.flagAffectedBookingsForMaintenanceInTx(
              tx,
              {
                organizationId,
                branchId: resource.branchId,
                resourceId: resource.id,
              },
            );
        }
      } else if (
        nextStatus === sms_resourceMaintenanceLogs_status.completed &&
        dto.reactivateResource === true &&
        resource.status === sms_resources_status.under_maintenance
      ) {
        await tx.sms_resources.update({
          where: { id: resource.id },
          data: { status: sms_resources_status.active },
        });
        resourceStatusUpdatedTo = sms_resources_status.active;
        created.resource.status = sms_resources_status.active;
      }

      if (resourceStatusUpdatedTo) {
        await ResourceAccessHelper.recordAuditLog(
          tx,
          organizationId,
          user.id,
          'RESOURCE_STATUS_CHANGED',
          { id: resource.id, status: resource.status },
          {
            id: resource.id,
            status: resourceStatusUpdatedTo,
            maintenanceLogId: created.id,
            flaggedAppointmentsCount: flaggedAppointments.length,
          },
          ipAddress,
        );
      }

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        user.id,
        'MAINTENANCE_CREATED',
        null,
        this.serializeMaintenance(created),
        ipAddress,
      );

      const requiresReactivationConfirmation =
        nextStatus === sms_resourceMaintenanceLogs_status.completed &&
        created.resource.status === sms_resources_status.under_maintenance &&
        dto.reactivateResource === undefined;

      return {
        maintenanceLog: this.serializeMaintenance(created),
        resourceStatusUpdatedTo,
        requiresReactivationConfirmation,
        flaggedAppointmentsCount: flaggedAppointments.length,
        flaggedAppointments,
      };
    });

    return result;
  }

  async updateMaintenanceLog(
    organizationId: string,
    id: string,
    dto: UpdateMaintenanceLogDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.sms_resourceMaintenanceLogs.findFirst({
      where: {
        id,
        resource: { organizationId, deletedAt: null },
      },
      include: {
        resource: { select: { id: true, label: true, branchId: true, status: true } },
      },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'MAINTENANCE_NOT_FOUND',
        message: 'Maintenance log not found in this organization.',
      });
    }

    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.edit',
      existing.resource.branchId,
    );

    const nextStartDate = dto.startDate ? parseDateOnly(dto.startDate) : existing.startDate;
    const nextEndDate =
      dto.endDate !== undefined
        ? dto.endDate
          ? parseDateOnly(dto.endDate)
          : null
        : existing.endDate;
    this.validateDates(nextStartDate, nextEndDate);

    if (dto.costAmount !== undefined && dto.costAmount !== null && dto.costAmount < 0) {
      throw new BadRequestException({
        code: 'INVALID_MAINTENANCE_COST',
        message: 'Maintenance cost must be a non-negative monetary value.',
      });
    }

    const nextStatus = dto.status ?? existing.status;

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.sms_resourceMaintenanceLogs.update({
        where: { id },
        data: {
          ...(dto.maintenanceType !== undefined ? { maintenanceType: dto.maintenanceType } : {}),
          ...(dto.reportedIssue !== undefined
            ? { reportedIssue: dto.reportedIssue ? dto.reportedIssue.trim() : null }
            : {}),
          startDate: nextStartDate,
          endDate: nextEndDate,
          ...(dto.costAmount !== undefined
            ? {
                costAmount:
                  dto.costAmount !== null ? new Prisma.Decimal(dto.costAmount.toFixed(2)) : null,
              }
            : {}),
          ...(dto.vendorName !== undefined
            ? { vendorName: dto.vendorName ? dto.vendorName.trim() : null }
            : {}),
          status: nextStatus,
        },
        select: {
          id: true,
          resourceId: true,
          maintenanceType: true,
          reportedIssue: true,
          startDate: true,
          endDate: true,
          costAmount: true,
          vendorName: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          resource: {
            select: {
              id: true,
              label: true,
              status: true,
              branchId: true,
              branch: { select: { id: true, name: true, code: true } },
              resourceType: { select: { id: true, name: true, category: true } },
            },
          },
          createdBy: { select: { id: true, displayName: true } },
        },
      });

      let resourceStatusUpdatedTo: sms_resources_status | null = null;
      let flaggedAppointments: any[] = [];
      if (
        dto.setResourceUnderMaintenance &&
        nextStatus !== sms_resourceMaintenanceLogs_status.completed &&
        existing.resource.status === sms_resources_status.active
      ) {
        await tx.sms_resources.update({
          where: { id: existing.resourceId },
          data: { status: sms_resources_status.under_maintenance },
        });
        resourceStatusUpdatedTo = sms_resources_status.under_maintenance;
        updated.resource.status = sms_resources_status.under_maintenance;
        if (this.appointmentConflictAdapter) {
          flaggedAppointments =
            await this.appointmentConflictAdapter.flagAffectedBookingsForMaintenanceInTx(
              tx,
              {
                organizationId,
                branchId: existing.resource.branchId,
                resourceId: existing.resourceId,
              },
            );
        }
      } else if (
        nextStatus === sms_resourceMaintenanceLogs_status.completed &&
        dto.reactivateResource === true &&
        existing.resource.status === sms_resources_status.under_maintenance
      ) {
        await tx.sms_resources.update({
          where: { id: existing.resourceId },
          data: { status: sms_resources_status.active },
        });
        resourceStatusUpdatedTo = sms_resources_status.active;
        updated.resource.status = sms_resources_status.active;
      }

      if (resourceStatusUpdatedTo) {
        await ResourceAccessHelper.recordAuditLog(
          tx,
          organizationId,
          user.id,
          'RESOURCE_STATUS_CHANGED',
          { id: existing.resourceId, status: existing.resource.status },
          {
            id: existing.resourceId,
            status: resourceStatusUpdatedTo,
            maintenanceLogId: id,
            flaggedAppointmentsCount: flaggedAppointments.length,
          },
          ipAddress,
        );
      }

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        user.id,
        nextStatus === sms_resourceMaintenanceLogs_status.completed &&
          existing.status !== sms_resourceMaintenanceLogs_status.completed
          ? 'MAINTENANCE_COMPLETED'
          : 'MAINTENANCE_UPDATED',
        this.serializeMaintenance(existing),
        this.serializeMaintenance(updated),
        ipAddress,
      );

      const requiresReactivationConfirmation =
        nextStatus === sms_resourceMaintenanceLogs_status.completed &&
        updated.resource.status === sms_resources_status.under_maintenance &&
        dto.reactivateResource === undefined;

      return {
        maintenanceLog: this.serializeMaintenance(updated),
        resourceStatusUpdatedTo,
        requiresReactivationConfirmation,
        flaggedAppointmentsCount: flaggedAppointments.length,
        flaggedAppointments,
      };
    });

    return result;
  }

  async updateMaintenanceStatus(
    organizationId: string,
    id: string,
    dto: UpdateMaintenanceStatusDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    return this.updateMaintenanceLog(
      organizationId,
      id,
      {
        status: dto.status,
        endDate: dto.endDate,
        reactivateResource: dto.reactivateResource,
        setResourceUnderMaintenance: dto.setResourceUnderMaintenance,
      },
      user,
      ipAddress,
    );
  }
}
