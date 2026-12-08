import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, sms_resources_status } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import {
  formatDate,
  formatTime,
  parseDateOnly,
  parseTimeToDate,
  timeToMinutes,
} from '../../staff-scheduling/utils/time-range.util';
import { AppointmentConflictAdapter } from '../adapters/appointment-conflict.adapter';
import {
  BulkCreateResourceBlockDto,
  CheckResourceBlockConflictsDto,
  CreateResourceBlockDto,
  QueryResourceBlockDto,
  UpdateResourceBlockDto,
} from '../dto/resource-block.dto';
import { ResourceAccessHelper } from '../utils/resource-access.util';

@Injectable()
export class ResourceBlocksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointmentConflictAdapter: AppointmentConflictAdapter,
    @Optional()
    private readonly permissionResolver?: EffectivePermissionResolverService,
  ) {}

  private serializeBlock(block: any) {
    const isOngoing = Boolean(block.isRecurring && !block.recurrenceEndDate);
    return {
      id: block.id,
      resourceId: block.resourceId,
      resource: block.resource || null,
      branchId: block.branchId,
      branch: block.branch || null,
      blockDate: formatDate(block.blockDate),
      startTime: formatTime(block.startTime),
      endTime: formatTime(block.endTime),
      reasonCategory: block.reasonCategory,
      note: block.note || null,
      isRecurring: block.isRecurring,
      recurrenceEndDate: block.recurrenceEndDate ? formatDate(block.recurrenceEndDate) : null,
      isOngoing,
      ongoingWarning: isOngoing ? 'Ongoing — no end date set.' : null,
      createdBy: block.createdBy || null,
      createdAt: block.createdAt,
      updatedAt: block.updatedAt,
    };
  }

  /**
   * Determines whether two resource block windows overlap on dates and time-of-day.
   */
  private doBlockWindowsOverlap(
    candidate: {
      blockDate: Date;
      startMin: number;
      endMin: number;
      isRecurring: boolean;
      recurrenceEndDate: Date | null;
    },
    existing: {
      blockDate: Date;
      startTime: Date;
      endTime: Date;
      isRecurring: boolean;
      recurrenceEndDate: Date | null;
    },
  ): boolean {
    const exStartMin = timeToMinutes(existing.startTime);
    const exEndMin = timeToMinutes(existing.endTime);

    // Time-of-day half-open interval overlap [start, end)
    if (!(candidate.startMin < exEndMin && candidate.endMin > exStartMin)) {
      return false;
    }

    const candStart = candidate.blockDate;
    const exStart = parseDateOnly(formatDate(existing.blockDate));

    if (!candidate.isRecurring && !existing.isRecurring) {
      return candStart.getTime() === exStart.getTime();
    }

    if (!candidate.isRecurring && existing.isRecurring) {
      if (candStart < exStart) return false;
      if (
        existing.recurrenceEndDate &&
        candStart > parseDateOnly(formatDate(existing.recurrenceEndDate))
      ) {
        return false;
      }
      return candStart.getUTCDay() === exStart.getUTCDay();
    }

    if (candidate.isRecurring && !existing.isRecurring) {
      if (exStart < candStart) return false;
      if (candidate.recurrenceEndDate && exStart > candidate.recurrenceEndDate) {
        return false;
      }
      return exStart.getUTCDay() === candStart.getUTCDay();
    }

    // Both recurring: must share day of week and have overlapping date spans
    if (candStart.getUTCDay() !== exStart.getUTCDay()) {
      return false;
    }
    const candEnd = candidate.recurrenceEndDate;
    const exEnd = existing.recurrenceEndDate
      ? parseDateOnly(formatDate(existing.recurrenceEndDate))
      : null;

    if (candEnd && exStart > candEnd) return false;
    if (exEnd && candStart > exEnd) return false;
    return true;
  }

  private async validateResourceForBlocking(
    organizationId: string,
    branchId: string,
    resourceId: string,
  ) {
    const resource = await this.prisma.sms_resources.findFirst({
      where: {
        id: resourceId,
        organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        label: true,
        branchId: true,
        status: true,
      },
    });

    if (!resource) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Resource not found in this organization.',
      });
    }

    if (resource.branchId !== branchId) {
      throw new BadRequestException({
        code: 'RESOURCE_BRANCH_MISMATCH',
        message: `Resource "${resource.label}" does not belong to the selected branch.`,
      });
    }

    if (resource.status === sms_resources_status.retired) {
      throw new BadRequestException({
        code: 'RESOURCE_ALREADY_RETIRED',
        message: `Resource "${resource.label}" is retired and cannot be blocked.`,
      });
    }

    return resource;
  }

  private async findBlockAndAppointmentConflicts(params: {
    organizationId: string;
    branchId: string;
    resourceId: string;
    resourceLabel: string;
    blockDate: Date;
    startMin: number;
    endMin: number;
    isRecurring: boolean;
    recurrenceEndDate: Date | null;
    excludeBlockId?: string;
  }) {
    const existingBlocks = await this.prisma.sms_resourceBlockedTime.findMany({
      where: {
        resourceId: params.resourceId,
        branchId: params.branchId,
        ...(params.excludeBlockId ? { id: { not: params.excludeBlockId } } : {}),
      },
      select: {
        id: true,
        blockDate: true,
        startTime: true,
        endTime: true,
        reasonCategory: true,
        isRecurring: true,
        recurrenceEndDate: true,
      },
    });

    const overlappingBlocks = existingBlocks.filter((ex) =>
      this.doBlockWindowsOverlap(
        {
          blockDate: params.blockDate,
          startMin: params.startMin,
          endMin: params.endMin,
          isRecurring: params.isRecurring,
          recurrenceEndDate: params.recurrenceEndDate,
        },
        ex,
      ),
    );

    const appointmentConflicts =
      await this.appointmentConflictAdapter.findConflictingAppointmentsForResource({
        organizationId: params.organizationId,
        branchId: params.branchId,
        resourceId: params.resourceId,
        date: params.blockDate,
        startTimeMin: params.startMin,
        endTimeMin: params.endMin,
      });

    return {
      overlappingBlocks: overlappingBlocks.map((b) => ({
        id: b.id,
        resourceId: params.resourceId,
        resourceLabel: params.resourceLabel,
        blockDate: formatDate(b.blockDate),
        startTime: formatTime(b.startTime),
        endTime: formatTime(b.endTime),
        reasonCategory: b.reasonCategory,
        isRecurring: b.isRecurring,
      })),
      appointmentConflicts: appointmentConflicts.map((a) => ({
        ...a,
        resourceId: params.resourceId,
        resourceLabel: params.resourceLabel,
      })),
    };
  }

  async listBlocks(
    organizationId: string,
    query: QueryResourceBlockDto,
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

    const where: Prisma.sms_resourceBlockedTimeWhereInput = {
      resource: {
        organizationId,
        deletedAt: null,
      },
    };

    if (query.branchId) {
      where.branchId = query.branchId;
    } else if (!scope.isAllBranches && scope.allowedBranchIds) {
      where.branchId = { in: scope.allowedBranchIds };
    }

    if (query.resourceId) {
      where.resourceId = query.resourceId;
    }

    if (query.reasonCategory) {
      where.reasonCategory = query.reasonCategory;
    }

    if (query.startDate || query.endDate) {
      where.OR = [
        {
          blockDate: {
            ...(query.startDate ? { gte: parseDateOnly(query.startDate) } : {}),
            ...(query.endDate ? { lte: parseDateOnly(query.endDate) } : {}),
          },
        },
        { isRecurring: true },
      ];
    }

    if (query.search && query.search.trim()) {
      const term = query.search.trim();
      where.AND = [
        {
          OR: [
            { note: { contains: term, mode: 'insensitive' } },
            { resource: { label: { contains: term, mode: 'insensitive' } } },
          ],
        },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.sms_resourceBlockedTime.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ blockDate: 'desc' }, { startTime: 'asc' }],
        select: {
          id: true,
          resourceId: true,
          branchId: true,
          blockDate: true,
          startTime: true,
          endTime: true,
          reasonCategory: true,
          note: true,
          isRecurring: true,
          recurrenceEndDate: true,
          createdAt: true,
          updatedAt: true,
          resource: {
            select: {
              id: true,
              label: true,
              status: true,
              resourceType: { select: { id: true, name: true, category: true, iconKey: true } },
            },
          },
          branch: { select: { id: true, name: true, code: true } },
          createdBy: { select: { id: true, displayName: true, email: true } },
        },
      }),
      this.prisma.sms_resourceBlockedTime.count({ where }),
    ]);

    return createPaginatedResponse(
      items.map((item) => this.serializeBlock(item)),
      total,
      page,
      limit,
    );
  }

  async checkConflicts(
    organizationId: string,
    dto: CheckResourceBlockConflictsDto,
    user: AuthenticatedUser,
  ) {
    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.view',
      dto.branchId,
    );

    const startMin = timeToMinutes(dto.startTime);
    const endMin = timeToMinutes(dto.endTime);
    if (endMin <= startMin) {
      throw new BadRequestException({
        code: 'INVALID_TIME_RANGE',
        message: 'End time must be later than start time.',
      });
    }

    const blockDate = parseDateOnly(dto.blockDate);
    const isRecurring = Boolean(dto.isRecurring);
    const recurrenceEndDate =
      isRecurring && dto.recurrenceEndDate ? parseDateOnly(dto.recurrenceEndDate) : null;

    if (recurrenceEndDate && recurrenceEndDate < blockDate) {
      throw new BadRequestException({
        code: 'INVALID_RECURRENCE_DATE',
        message: 'Recurrence end date cannot be earlier than block date.',
      });
    }

    const blockConflicts: any[] = [];
    const appointmentConflicts: any[] = [];

    for (const resourceId of dto.resourceIds) {
      const resource = await this.validateResourceForBlocking(
        organizationId,
        dto.branchId,
        resourceId,
      );
      const res = await this.findBlockAndAppointmentConflicts({
        organizationId,
        branchId: dto.branchId,
        resourceId,
        resourceLabel: resource.label,
        blockDate,
        startMin,
        endMin,
        isRecurring,
        recurrenceEndDate,
        excludeBlockId: dto.excludeBlockId,
      });
      blockConflicts.push(...res.overlappingBlocks);
      appointmentConflicts.push(...res.appointmentConflicts);
    }

    return {
      hasConflict: blockConflicts.length > 0 || appointmentConflicts.length > 0,
      blockConflicts,
      appointmentConflicts,
    };
  }

  async createBlock(
    organizationId: string,
    dto: CreateResourceBlockDto,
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

    const resource = await this.validateResourceForBlocking(
      organizationId,
      dto.branchId,
      dto.resourceId,
    );

    const startMin = timeToMinutes(dto.startTime);
    const endMin = timeToMinutes(dto.endTime);
    if (endMin <= startMin) {
      throw new BadRequestException({
        code: 'INVALID_TIME_RANGE',
        message: 'End time must be later than start time.',
      });
    }

    const blockDate = parseDateOnly(dto.blockDate);
    const isRecurring = Boolean(dto.isRecurring);
    const recurrenceEndDate =
      isRecurring && dto.recurrenceEndDate ? parseDateOnly(dto.recurrenceEndDate) : null;

    if (recurrenceEndDate && recurrenceEndDate < blockDate) {
      throw new BadRequestException({
        code: 'INVALID_RECURRENCE_DATE',
        message: 'Recurrence end date must be on or after the block date.',
      });
    }

    const conflicts = await this.findBlockAndAppointmentConflicts({
      organizationId,
      branchId: dto.branchId,
      resourceId: dto.resourceId,
      resourceLabel: resource.label,
      blockDate,
      startMin,
      endMin,
      isRecurring,
      recurrenceEndDate,
    });

    if (conflicts.appointmentConflicts.length > 0) {
      throw new ConflictException({
        code: 'APPOINTMENT_CONFLICT',
        message: `Cannot block "${resource.label}": overlaps with ${conflicts.appointmentConflicts.length} confirmed appointment(s). Reassign or reschedule the appointment first.`,
        conflictingAppointments: conflicts.appointmentConflicts,
      });
    }

    if (conflicts.overlappingBlocks.length > 0) {
      throw new ConflictException({
        code: 'BLOCK_CONFLICT',
        message: `Cannot block "${resource.label}": overlaps with an existing resource block.`,
        conflictingBlocks: conflicts.overlappingBlocks,
      });
    }

    const created = await this.prisma.sms_resourceBlockedTime.create({
      data: {
        resourceId: dto.resourceId,
        branchId: dto.branchId,
        blockDate,
        startTime: parseTimeToDate(dto.startTime)!,
        endTime: parseTimeToDate(dto.endTime)!,
        reasonCategory: dto.reasonCategory || 'other',
        note: dto.note?.trim() || null,
        isRecurring,
        recurrenceEndDate,
        createdById: user.id,
      },
      select: {
        id: true,
        resourceId: true,
        branchId: true,
        blockDate: true,
        startTime: true,
        endTime: true,
        reasonCategory: true,
        note: true,
        isRecurring: true,
        recurrenceEndDate: true,
        createdAt: true,
        updatedAt: true,
        resource: {
          select: {
            id: true,
            label: true,
            resourceType: { select: { id: true, name: true, category: true } },
          },
        },
        branch: { select: { id: true, name: true, code: true } },
        createdBy: { select: { id: true, displayName: true } },
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_BLOCKED',
      null,
      this.serializeBlock(created),
      ipAddress,
    );

    return this.serializeBlock(created);
  }

  async bulkCreateBlocks(
    organizationId: string,
    dto: BulkCreateResourceBlockDto,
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

    const startMin = timeToMinutes(dto.startTime);
    const endMin = timeToMinutes(dto.endTime);
    if (endMin <= startMin) {
      throw new BadRequestException({
        code: 'INVALID_TIME_RANGE',
        message: 'End time must be later than start time.',
      });
    }

    const blockDate = parseDateOnly(dto.blockDate);
    const isRecurring = Boolean(dto.isRecurring);
    const recurrenceEndDate =
      isRecurring && dto.recurrenceEndDate ? parseDateOnly(dto.recurrenceEndDate) : null;

    if (recurrenceEndDate && recurrenceEndDate < blockDate) {
      throw new BadRequestException({
        code: 'INVALID_RECURRENCE_DATE',
        message: 'Recurrence end date must be on or after the block date.',
      });
    }

    const uniqueResourceIds = Array.from(new Set(dto.resourceIds));

    // Validate all selected resources before creating any records
    const allApptConflicts: any[] = [];
    const allBlockConflicts: any[] = [];
    for (const resourceId of uniqueResourceIds) {
      const resource = await this.validateResourceForBlocking(
        organizationId,
        dto.branchId,
        resourceId,
      );
      const res = await this.findBlockAndAppointmentConflicts({
        organizationId,
        branchId: dto.branchId,
        resourceId,
        resourceLabel: resource.label,
        blockDate,
        startMin,
        endMin,
        isRecurring,
        recurrenceEndDate,
      });
      allApptConflicts.push(...res.appointmentConflicts);
      allBlockConflicts.push(...res.overlappingBlocks);
    }

    if (allApptConflicts.length > 0) {
      throw new ConflictException({
        code: 'APPOINTMENT_CONFLICT',
        message: `Bulk block rejected due to ${allApptConflicts.length} conflicting appointment(s).`,
        conflictingAppointments: allApptConflicts,
      });
    }

    if (allBlockConflicts.length > 0) {
      throw new ConflictException({
        code: 'BLOCK_CONFLICT',
        message: `Bulk block rejected due to ${allBlockConflicts.length} overlapping resource block(s).`,
        conflictingBlocks: allBlockConflicts,
      });
    }

    const createdBlocks = await this.prisma.$transaction(async (tx) => {
      const results: any[] = [];
      for (const resourceId of uniqueResourceIds) {
        const created = await tx.sms_resourceBlockedTime.create({
          data: {
            resourceId,
            branchId: dto.branchId,
            blockDate,
            startTime: parseTimeToDate(dto.startTime)!,
            endTime: parseTimeToDate(dto.endTime)!,
            reasonCategory: dto.reasonCategory || 'other',
            note: dto.note?.trim() || null,
            isRecurring,
            recurrenceEndDate,
            createdById: user.id,
          },
          select: {
            id: true,
            resourceId: true,
            branchId: true,
            blockDate: true,
            startTime: true,
            endTime: true,
            reasonCategory: true,
            note: true,
            isRecurring: true,
            recurrenceEndDate: true,
            createdAt: true,
            updatedAt: true,
            resource: { select: { id: true, label: true } },
            branch: { select: { id: true, name: true, code: true } },
          },
        });
        results.push(created);
      }

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        user.id,
        'RESOURCE_BULK_BLOCKED',
        null,
        {
          branchId: dto.branchId,
          resourceIds: uniqueResourceIds,
          blockDate: dto.blockDate,
          startTime: dto.startTime,
          endTime: dto.endTime,
        },
        ipAddress,
      );

      return results;
    });

    return {
      count: createdBlocks.length,
      items: createdBlocks.map((b) => this.serializeBlock(b)),
      message: `${createdBlocks.length} resource(s) blocked successfully.`,
    };
  }

  async updateBlock(
    organizationId: string,
    id: string,
    dto: UpdateResourceBlockDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.sms_resourceBlockedTime.findFirst({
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
        code: 'BLOCK_NOT_FOUND',
        message: 'Resource block not found in this organization.',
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

    const nextDateStr = dto.blockDate || formatDate(existing.blockDate);
    const nextStartStr = dto.startTime || formatTime(existing.startTime)!;
    const nextEndStr = dto.endTime || formatTime(existing.endTime)!;
    const nextIsRecurring =
      dto.isRecurring !== undefined ? dto.isRecurring : existing.isRecurring;
    const nextRecEndStr =
      dto.recurrenceEndDate !== undefined
        ? dto.recurrenceEndDate
        : existing.recurrenceEndDate
        ? formatDate(existing.recurrenceEndDate)
        : null;

    const startMin = timeToMinutes(nextStartStr);
    const endMin = timeToMinutes(nextEndStr);
    if (endMin <= startMin) {
      throw new BadRequestException({
        code: 'INVALID_TIME_RANGE',
        message: 'End time must be later than start time.',
      });
    }

    const blockDate = parseDateOnly(nextDateStr);
    const recurrenceEndDate =
      nextIsRecurring && nextRecEndStr ? parseDateOnly(nextRecEndStr) : null;

    if (recurrenceEndDate && recurrenceEndDate < blockDate) {
      throw new BadRequestException({
        code: 'INVALID_RECURRENCE_DATE',
        message: 'Recurrence end date must be on or after the block date.',
      });
    }

    const conflicts = await this.findBlockAndAppointmentConflicts({
      organizationId,
      branchId: existing.branchId,
      resourceId: existing.resourceId,
      resourceLabel: existing.resource.label,
      blockDate,
      startMin,
      endMin,
      isRecurring: nextIsRecurring,
      recurrenceEndDate,
      excludeBlockId: id,
    });

    if (conflicts.appointmentConflicts.length > 0) {
      throw new ConflictException({
        code: 'APPOINTMENT_CONFLICT',
        message: `Updated block overlaps with ${conflicts.appointmentConflicts.length} confirmed appointment(s).`,
        conflictingAppointments: conflicts.appointmentConflicts,
      });
    }

    if (conflicts.overlappingBlocks.length > 0) {
      throw new ConflictException({
        code: 'BLOCK_CONFLICT',
        message: 'Updated block overlaps with another block on this resource.',
        conflictingBlocks: conflicts.overlappingBlocks,
      });
    }

    const updated = await this.prisma.sms_resourceBlockedTime.update({
      where: { id },
      data: {
        blockDate,
        startTime: parseTimeToDate(nextStartStr)!,
        endTime: parseTimeToDate(nextEndStr)!,
        reasonCategory: dto.reasonCategory ?? existing.reasonCategory,
        note: dto.note !== undefined ? (dto.note ? dto.note.trim() : null) : existing.note,
        isRecurring: nextIsRecurring,
        recurrenceEndDate,
      },
      select: {
        id: true,
        resourceId: true,
        branchId: true,
        blockDate: true,
        startTime: true,
        endTime: true,
        reasonCategory: true,
        note: true,
        isRecurring: true,
        recurrenceEndDate: true,
        createdAt: true,
        updatedAt: true,
        resource: {
          select: {
            id: true,
            label: true,
            resourceType: { select: { id: true, name: true, category: true } },
          },
        },
        branch: { select: { id: true, name: true, code: true } },
        createdBy: { select: { id: true, displayName: true } },
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_BLOCK_UPDATED',
      this.serializeBlock(existing),
      this.serializeBlock(updated),
      ipAddress,
    );

    return this.serializeBlock(updated);
  }

  async cancelBlock(
    organizationId: string,
    id: string,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.sms_resourceBlockedTime.findFirst({
      where: {
        id,
        resource: { organizationId, deletedAt: null },
      },
      select: {
        id: true,
        resourceId: true,
        branchId: true,
        blockDate: true,
        startTime: true,
        endTime: true,
        reasonCategory: true,
      },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'BLOCK_NOT_FOUND',
        message: 'Resource block not found in this organization.',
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

    await this.prisma.sms_resourceBlockedTime.delete({ where: { id } });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      user.id,
      'RESOURCE_BLOCK_CANCELLED',
      this.serializeBlock(existing),
      null,
      ipAddress,
    );

    return {
      deleted: true,
      id,
      message: 'Resource block cancelled successfully.',
    };
  }
}
