import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { sms_resources_status } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import {
  formatDate,
  formatTime,
  generateSlots,
  minutesToTime,
  parseDateOnly,
  subtractIntervals,
  timeToMinutes,
} from '../../staff-scheduling/utils/time-range.util';
import { AppointmentConflictAdapter } from '../adapters/appointment-conflict.adapter';
import {
  BranchResourceAvailabilityQueryDto,
  CheckServiceResourceSlotDto,
  ResourceAvailabilityQueryDto,
} from '../dto/resource-availability.dto';
import { ResourceAccessHelper } from '../utils/resource-access.util';

export interface ResourceBlockWindow {
  id: string;
  start: string;
  end: string;
  reasonCategory: string;
  note: string | null;
  isRecurring: boolean;
  isOngoing: boolean;
}

@Injectable()
export class ResourceAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointmentConflictAdapter: AppointmentConflictAdapter,
    @Optional()
    private readonly permissionResolver?: EffectivePermissionResolverService,
  ) {}

  private doesBlockApplyOnDate(block: any, targetDate: Date, targetDateStr: string): boolean {
    const blockDateStr = formatDate(block.blockDate);
    if (blockDateStr === targetDateStr) {
      return true;
    }
    if (!block.isRecurring) {
      return false;
    }
    const blockStart = parseDateOnly(blockDateStr);
    if (targetDate < blockStart) {
      return false;
    }
    if (block.recurrenceEndDate) {
      const recEnd = parseDateOnly(formatDate(block.recurrenceEndDate));
      if (targetDate > recEnd) {
        return false;
      }
    }
    return targetDate.getUTCDay() === blockStart.getUTCDay();
  }

  /**
   * Resolves branch working intervals (respecting branch override -> org default -> holidays) and org timezone.
   */
  private async resolveBranchScheduleContext(
    organizationId: string,
    branchId: string,
    targetDate: Date,
  ): Promise<{
    timezone: string;
    isOpen: boolean;
    openMin: number;
    closeMin: number;
    breakIntervals: Array<{ startMin: number; endMin: number }>;
    holidayName: string | null;
  }> {
    const dayOfWeek = targetDate.getUTCDay();

    const [orgSettings, branchHours, orgHours, holidays] = await Promise.all([
      this.prisma.sms_organizationSettings.findUnique({
        where: { organizationId },
        select: { timezone: true },
      }),
      this.prisma.sms_businessHours.findFirst({
        where: { organizationId, branchId, dayOfWeek, deletedAt: null },
        select: {
          isOpen: true,
          openTime: true,
          closeTime: true,
          breakStartTime: true,
          breakEndTime: true,
        },
      }),
      this.prisma.sms_businessHours.findFirst({
        where: { organizationId, branchId: null, dayOfWeek, deletedAt: null },
        select: {
          isOpen: true,
          openTime: true,
          closeTime: true,
          breakStartTime: true,
          breakEndTime: true,
        },
      }),
      this.prisma.sms_holidays.findMany({
        where: {
          organizationId,
          status: 'active',
          deletedAt: null,
          OR: [{ branchId }, { branchId: null }],
        },
        select: {
          name: true,
          holidayDate: true,
          isRecurringAnnually: true,
        },
      }),
    ]);

    const timezone = orgSettings?.timezone || 'Asia/Kolkata';

    const targetMonthDay = formatDate(targetDate).slice(5);
    const targetDateStr = formatDate(targetDate);
    const matchingHoliday = holidays.find((h) => {
      const hStr = formatDate(h.holidayDate);
      if (hStr === targetDateStr) return true;
      return h.isRecurringAnnually && hStr.slice(5) === targetMonthDay;
    });

    if (matchingHoliday) {
      return {
        timezone,
        isOpen: false,
        openMin: 0,
        closeMin: 0,
        breakIntervals: [],
        holidayName: matchingHoliday.name,
      };
    }

    const effectiveHours = branchHours || orgHours;
    if (!effectiveHours) {
      // Fallback standard salon hours when business hours haven't been configured yet
      return {
        timezone,
        isOpen: true,
        openMin: 9 * 60,
        closeMin: 21 * 60,
        breakIntervals: [],
        holidayName: null,
      };
    }

    if (!effectiveHours.isOpen || !effectiveHours.openTime || !effectiveHours.closeTime) {
      return {
        timezone,
        isOpen: false,
        openMin: 0,
        closeMin: 0,
        breakIntervals: [],
        holidayName: null,
      };
    }

    const openMin = timeToMinutes(effectiveHours.openTime);
    const closeMin = timeToMinutes(effectiveHours.closeTime);
    const breakIntervals: Array<{ startMin: number; endMin: number }> = [];
    if (effectiveHours.breakStartTime && effectiveHours.breakEndTime) {
      const bs = timeToMinutes(effectiveHours.breakStartTime);
      const be = timeToMinutes(effectiveHours.breakEndTime);
      if (be > bs) {
        breakIntervals.push({ startMin: bs, endMin: be });
      }
    }

    return {
      timezone,
      isOpen: closeMin > openMin,
      openMin,
      closeMin,
      breakIntervals,
      holidayName: null,
    };
  }

  /**
   * Computes single-resource availability on a date.
   */
  async getResourceAvailability(
    organizationId: string,
    resourceId: string,
    query: ResourceAvailabilityQueryDto,
    user?: AuthenticatedUser,
  ) {
    const resource = await this.prisma.sms_resources.findFirst({
      where: { id: resourceId, organizationId, deletedAt: null },
      select: {
        id: true,
        label: true,
        capacity: true,
        status: true,
        branchId: true,
        resourceTypeId: true,
        branch: { select: { id: true, name: true, code: true } },
        resourceType: { select: { id: true, name: true, category: true, iconKey: true } },
      },
    });

    if (!resource) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Resource not found in this organization.',
      });
    }

    if (user) {
      await ResourceAccessHelper.resolveBranchScope(
        this.prisma,
        this.permissionResolver,
        user,
        organizationId,
        'resource.view',
        resource.branchId,
      );
    }

    const targetDate = parseDateOnly(query.date);
    const dateStr = formatDate(targetDate);
    const slotDuration = query.slotDurationMinutes || 30;
    const scheduleCtx = await this.resolveBranchScheduleContext(
      organizationId,
      resource.branchId,
      targetDate,
    );

    const unavailabilityReasons: string[] = [];
    if (resource.status !== sms_resources_status.active) {
      unavailabilityReasons.push(
        resource.status === sms_resources_status.under_maintenance
          ? 'Resource is currently Under Maintenance'
          : 'Resource is Retired',
      );
    }
    if (scheduleCtx.holidayName) {
      unavailabilityReasons.push(`Branch holiday: ${scheduleCtx.holidayName}`);
    } else if (!scheduleCtx.isOpen) {
      unavailabilityReasons.push('Branch is closed on this day');
    }

    const [blocks, appointments] = await Promise.all([
      this.prisma.sms_resourceBlockedTime.findMany({
        where: {
          resourceId,
          branchId: resource.branchId,
          OR: [{ blockDate: targetDate }, { isRecurring: true }],
        },
        orderBy: { startTime: 'asc' },
      }),
      this.appointmentConflictAdapter.getConfirmedAppointmentsForDate(
        organizationId,
        resource.branchId,
        targetDate,
        [resourceId],
      ),
    ]);

    const blockedWindows: ResourceBlockWindow[] = blocks
      .filter((b) => this.doesBlockApplyOnDate(b, targetDate, dateStr))
      .map((b) => ({
        id: b.id,
        start: formatTime(b.startTime)!,
        end: formatTime(b.endTime)!,
        reasonCategory: b.reasonCategory,
        note: b.note || null,
        isRecurring: b.isRecurring,
        isOngoing: Boolean(b.isRecurring && !b.recurrenceEndDate),
      }));

    const isBookable =
      resource.status === sms_resources_status.active &&
      scheduleCtx.isOpen &&
      unavailabilityReasons.length === 0;

    let availableIntervals: Array<{ start: string; end: string }> = [];
    let timeSlots: Array<{ start: string; end: string; durationMinutes: number; remainingCapacity: number }> = [];

    if (isBookable) {
      // Blocked times always make the entire resource unavailable regardless of capacity
      const hardBusy = [
        ...scheduleCtx.breakIntervals,
        ...blockedWindows.map((bw) => ({
          startMin: timeToMinutes(bw.start),
          endMin: timeToMinutes(bw.end),
        })),
      ];

      // If capacity === 1, appointments also hard-block the slot
      if (resource.capacity <= 1) {
        for (const appt of appointments) {
          hardBusy.push({ startMin: appt.startMin, endMin: appt.endMin });
        }
      }

      const freeIntervals = subtractIntervals(
        scheduleCtx.openMin,
        scheduleCtx.closeMin,
        hardBusy,
      );

      availableIntervals = freeIntervals.map((fi) => ({
        start: minutesToTime(fi.startMin),
        end: minutesToTime(fi.endMin),
      }));

      const candidateSlots = generateSlots(freeIntervals, slotDuration, 15);
      timeSlots = candidateSlots
        .map((slot) => {
          const sMin = timeToMinutes(slot.start);
          const eMin = timeToMinutes(slot.end);
          const occupied = appointments.filter(
            (a) => sMin < a.endMin && eMin > a.startMin,
          ).length;
          const remainingCapacity = Math.max(0, resource.capacity - occupied);
          return {
            ...slot,
            remainingCapacity,
          };
        })
        .filter((s) => s.remainingCapacity > 0);
    }

    return {
      resource,
      organizationId,
      branchId: resource.branchId,
      date: dateStr,
      timezone: scheduleCtx.timezone,
      isOpen: scheduleCtx.isOpen,
      operatingHours: scheduleCtx.isOpen
        ? {
            start: minutesToTime(scheduleCtx.openMin),
            end: minutesToTime(scheduleCtx.closeMin),
          }
        : null,
      isBookable,
      unavailabilityReasons,
      blockedWindows,
      appointments: appointments.map((a) => ({
        appointmentId: a.appointmentId,
        start: minutesToTime(a.startMin),
        end: minutesToTime(a.endMin),
      })),
      availableIntervals,
      timeSlots,
    };
  }

  /**
   * Batch availability view for all resources in a branch on a given date.
   */
  async getBranchResourcesAvailability(
    organizationId: string,
    query: BranchResourceAvailabilityQueryDto,
    user: AuthenticatedUser,
  ) {
    await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.view',
      query.branchId,
    );

    const targetDate = parseDateOnly(query.date);
    const dateStr = formatDate(targetDate);
    const scheduleCtx = await this.resolveBranchScheduleContext(
      organizationId,
      query.branchId,
      targetDate,
    );

    let filterTypeIds: string[] | undefined;
    if (query.resourceTypeId) {
      filterTypeIds = [query.resourceTypeId];
    } else if (query.serviceId) {
      const serviceReqs = await this.prisma.sms_serviceRequiredResources.findMany({
        where: { serviceId: query.serviceId, service: { organizationId, deletedAt: null } },
        select: { resourceTypeId: true },
      });
      if (serviceReqs.length > 0) {
        filterTypeIds = serviceReqs.map((r) => r.resourceTypeId);
      }
    }

    const resources = await this.prisma.sms_resources.findMany({
      where: {
        organizationId,
        branchId: query.branchId,
        deletedAt: null,
        ...(filterTypeIds ? { resourceTypeId: { in: filterTypeIds } } : {}),
      },
      orderBy: [{ resourceType: { name: 'asc' } }, { label: 'asc' }],
      select: {
        id: true,
        label: true,
        capacity: true,
        status: true,
        notes: true,
        resourceTypeId: true,
        resourceType: {
          select: { id: true, name: true, category: true, iconKey: true, status: true },
        },
      },
    });

    const resourceIds = resources.map((r) => r.id);
    const [allBlocks, allAppointments] = await Promise.all([
      resourceIds.length > 0
        ? this.prisma.sms_resourceBlockedTime.findMany({
            where: {
              branchId: query.branchId,
              resourceId: { in: resourceIds },
              OR: [{ blockDate: targetDate }, { isRecurring: true }],
            },
            orderBy: { startTime: 'asc' },
          })
        : Promise.resolve([]),
      resourceIds.length > 0
        ? this.appointmentConflictAdapter.getConfirmedAppointmentsForDate(
            organizationId,
            query.branchId,
            targetDate,
            resourceIds,
          )
        : Promise.resolve([]),
    ]);

    const blocksByResource = new Map<string, ResourceBlockWindow[]>();
    for (const b of allBlocks) {
      if (!this.doesBlockApplyOnDate(b, targetDate, dateStr)) continue;
      const list = blocksByResource.get(b.resourceId) || [];
      list.push({
        id: b.id,
        start: formatTime(b.startTime)!,
        end: formatTime(b.endTime)!,
        reasonCategory: b.reasonCategory,
        note: b.note || null,
        isRecurring: b.isRecurring,
        isOngoing: Boolean(b.isRecurring && !b.recurrenceEndDate),
      });
      blocksByResource.set(b.resourceId, list);
    }

    const apptsByResource = new Map<string, typeof allAppointments>();
    for (const appt of allAppointments) {
      const list = apptsByResource.get(appt.resourceId) || [];
      list.push(appt);
      apptsByResource.set(appt.resourceId, list);
    }

    const resourceSchedules = resources.map((res) => {
      const blockedWindows = blocksByResource.get(res.id) || [];
      const appts = apptsByResource.get(res.id) || [];
      const isBookable =
        res.status === sms_resources_status.active && scheduleCtx.isOpen;

      let availableIntervals: Array<{ start: string; end: string }> = [];
      if (isBookable) {
        const hardBusy = [
          ...scheduleCtx.breakIntervals,
          ...blockedWindows.map((bw) => ({
            startMin: timeToMinutes(bw.start),
            endMin: timeToMinutes(bw.end),
          })),
          ...(res.capacity <= 1
            ? appts.map((a) => ({ startMin: a.startMin, endMin: a.endMin }))
            : []),
        ];
        availableIntervals = subtractIntervals(
          scheduleCtx.openMin,
          scheduleCtx.closeMin,
          hardBusy,
        ).map((fi) => ({
          start: minutesToTime(fi.startMin),
          end: minutesToTime(fi.endMin),
        }));
      }

      return {
        ...res,
        isBookable,
        blockedWindows,
        appointments: appts.map((a) => ({
          appointmentId: a.appointmentId,
          start: minutesToTime(a.startMin),
          end: minutesToTime(a.endMin),
        })),
        availableIntervals,
      };
    });

    return {
      branchId: query.branchId,
      date: dateStr,
      timezone: scheduleCtx.timezone,
      isOpen: scheduleCtx.isOpen,
      holidayName: scheduleCtx.holidayName,
      operatingHours: scheduleCtx.isOpen
        ? {
            start: minutesToTime(scheduleCtx.openMin),
            end: minutesToTime(scheduleCtx.closeMin),
          }
        : null,
      resources: resourceSchedules,
    };
  }

  /**
   * Reusable concurrency-safe check for Module 18 booking engine:
   * Verifies that all required resources for a service are available at [startTime, endTime)
   * using PostgreSQL transactional advisory locking.
   */
  async checkServiceResourceSlot(
    organizationId: string,
    dto: CheckServiceResourceSlotDto,
  ) {
    const startMin = timeToMinutes(dto.startTime);
    const endMin = timeToMinutes(dto.endTime);
    if (endMin <= startMin) {
      throw new BadRequestException({
        code: 'INVALID_TIME_RANGE',
        message: 'End time must be later than start time.',
      });
    }

    const targetDate = parseDateOnly(dto.date);
    const dateStr = formatDate(targetDate);

    return this.prisma.$transaction(async (tx) => {
      // Deterministic 64-bit advisory lock key scoped to org + branch + date
      const lockSeed = `${organizationId}:${dto.branchId}:${dateStr}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockSeed})::bigint)`;

      const scheduleCtx = await this.resolveBranchScheduleContext(
        organizationId,
        dto.branchId,
        targetDate,
      );

      if (!scheduleCtx.isOpen) {
        return {
          available: false,
          reason: scheduleCtx.holidayName
            ? `Branch holiday: ${scheduleCtx.holidayName}`
            : 'Branch is closed on this date',
          requirements: [],
        };
      }

      if (startMin < scheduleCtx.openMin || endMin > scheduleCtx.closeMin) {
        return {
          available: false,
          reason: 'Requested slot falls outside branch operating hours',
          requirements: [],
        };
      }

      const serviceReqs = await tx.sms_serviceRequiredResources.findMany({
        where: {
          serviceId: dto.serviceId,
          service: { organizationId, deletedAt: null },
        },
        include: {
          resourceType: { select: { id: true, name: true, category: true } },
        },
      });

      if (serviceReqs.length === 0) {
        return { available: true, reason: null, requirements: [] };
      }

      const typeIds = serviceReqs.map((r) => r.resourceTypeId);
      const branchResources = await tx.sms_resources.findMany({
        where: {
          organizationId,
          branchId: dto.branchId,
          resourceTypeId: { in: typeIds },
          deletedAt: null,
          status: sms_resources_status.active,
        },
        select: { id: true, label: true, capacity: true, resourceTypeId: true },
      });

      const resourceIds = branchResources.map((r) => r.id);
      const [blocks, appointments] = await Promise.all([
        resourceIds.length > 0
          ? tx.sms_resourceBlockedTime.findMany({
              where: {
                branchId: dto.branchId,
                resourceId: { in: resourceIds },
                OR: [{ blockDate: targetDate }, { isRecurring: true }],
              },
            })
          : Promise.resolve([] as any[]),
        resourceIds.length > 0
          ? this.appointmentConflictAdapter.getConfirmedAppointmentsForDate(
              organizationId,
              dto.branchId,
              targetDate,
              resourceIds,
            )
          : Promise.resolve([] as Array<{ resourceId: string; startMin: number; endMin: number; appointmentId: string }>),
      ]);

      let allRequiredSatisfied = true;
      const evaluation: any[] = [];

      for (const req of serviceReqs) {
        const matchingResources = branchResources.filter(
          (r) => r.resourceTypeId === req.resourceTypeId,
        );

        let availableCapacity = 0;
        const candidateResources: Array<{ id: string; label: string; remainingCapacity: number }> = [];

        for (const res of matchingResources) {
          const isBlocked = blocks.some(
            (b) =>
              b.resourceId === res.id &&
              this.doesBlockApplyOnDate(b, targetDate, dateStr) &&
              startMin < timeToMinutes(b.endTime) &&
              endMin > timeToMinutes(b.startTime),
          );
          if (isBlocked) continue;

          const occupied = appointments.filter(
            (a) =>
              a.resourceId === res.id &&
              startMin < a.endMin &&
              endMin > a.startMin,
          ).length;

          const remaining = Math.max(0, res.capacity - occupied);
          if (remaining > 0) {
            availableCapacity += remaining;
            candidateResources.push({
              id: res.id,
              label: res.label,
              remainingCapacity: remaining,
            });
          }
        }

        const satisfied = availableCapacity >= req.quantityRequired;
        if (req.requirementLevel === 'required' && !satisfied) {
          allRequiredSatisfied = false;
        }

        evaluation.push({
          resourceTypeId: req.resourceTypeId,
          resourceTypeName: req.resourceType.name,
          requirementLevel: req.requirementLevel,
          quantityRequired: req.quantityRequired,
          availableCapacity,
          satisfied,
          candidateResources,
        });
      }

      return {
        available: allRequiredSatisfied,
        reason: allRequiredSatisfied
          ? null
          : 'Insufficient available physical resources for the requested slot',
        requirements: evaluation,
      };
    });
  }

  /**
   * Live dynamic overview dashboard statistics scoped by organization and permitted branch(es).
   */
  async getOverview(
    organizationId: string,
    branchId: string | undefined,
    user: AuthenticatedUser,
  ) {
    const scope = await ResourceAccessHelper.resolveBranchScope(
      this.prisma,
      this.permissionResolver,
      user,
      organizationId,
      'resource.view',
      branchId,
    );

    const resourceWhere: any = {
      organizationId,
      deletedAt: null,
    };
    if (branchId) {
      resourceWhere.branchId = branchId;
    } else if (!scope.isAllBranches && scope.allowedBranchIds) {
      resourceWhere.branchId = { in: scope.allowedBranchIds };
    }

    const todayStr = formatDate(new Date());
    const todayDate = parseDateOnly(todayStr);

    const [
      totalTypes,
      activeTypes,
      resourcesByStatus,
      resourcesByType,
      allBranchBlocks,
      openMaintenanceCount,
      inProgressMaintenanceCount,
      maintenanceSpend,
      recentMaintenance,
      upcomingBlocks,
    ] = await Promise.all([
      this.prisma.sms_resourceTypes.count({ where: { organizationId } }),
      this.prisma.sms_resourceTypes.count({
        where: { organizationId, status: 'active' },
      }),
      this.prisma.sms_resources.groupBy({
        by: ['status'],
        where: resourceWhere,
        _count: { id: true },
      }),
      this.prisma.sms_resources.groupBy({
        by: ['resourceTypeId'],
        where: resourceWhere,
        _count: { id: true },
      }),
      this.prisma.sms_resourceBlockedTime.findMany({
        where: {
          resource: resourceWhere,
          OR: [{ blockDate: todayDate }, { isRecurring: true }],
        },
        select: {
          id: true,
          blockDate: true,
          isRecurring: true,
          recurrenceEndDate: true,
        },
      }),
      this.prisma.sms_resourceMaintenanceLogs.count({
        where: { resource: resourceWhere, status: 'open' },
      }),
      this.prisma.sms_resourceMaintenanceLogs.count({
        where: { resource: resourceWhere, status: 'in_progress' },
      }),
      this.prisma.sms_resourceMaintenanceLogs.aggregate({
        where: { resource: resourceWhere },
        _sum: { costAmount: true },
      }),
      this.prisma.sms_resourceMaintenanceLogs.findMany({
        where: { resource: resourceWhere },
        take: 5,
        orderBy: [{ createdAt: 'desc' }],
        select: {
          id: true,
          maintenanceType: true,
          reportedIssue: true,
          startDate: true,
          status: true,
          costAmount: true,
          resource: {
            select: {
              id: true,
              label: true,
              branch: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.sms_resourceBlockedTime.findMany({
        where: {
          resource: resourceWhere,
          OR: [{ blockDate: { gte: todayDate } }, { isRecurring: true }],
        },
        take: 5,
        orderBy: [{ blockDate: 'asc' }, { startTime: 'asc' }],
        select: {
          id: true,
          blockDate: true,
          startTime: true,
          endTime: true,
          reasonCategory: true,
          isRecurring: true,
          recurrenceEndDate: true,
          resource: {
            select: {
              id: true,
              label: true,
              branch: { select: { id: true, name: true } },
            },
          },
        },
      }),
    ]);

    const typeMeta = await this.prisma.sms_resourceTypes.findMany({
      where: { organizationId },
      select: { id: true, name: true, category: true, iconKey: true, status: true },
    });
    const typeMap = new Map(typeMeta.map((t) => [t.id, t]));

    const statusCounts = { active: 0, under_maintenance: 0, retired: 0, total: 0 };
    for (const row of resourcesByStatus) {
      statusCounts[row.status] = row._count.id;
      statusCounts.total += row._count.id;
    }

    const blockedTodayCount = allBranchBlocks.filter((b) =>
      this.doesBlockApplyOnDate(b, todayDate, todayStr),
    ).length;

    return {
      kpis: {
        totalResourceTypes: totalTypes,
        activeResourceTypes: activeTypes,
        totalResources: statusCounts.total,
        activeResources: statusCounts.active,
        underMaintenanceResources: statusCounts.under_maintenance,
        retiredResources: statusCounts.retired,
        blockedTodayCount,
        openMaintenanceCount: openMaintenanceCount + inProgressMaintenanceCount,
        totalMaintenanceSpend: Number(maintenanceSpend._sum.costAmount || 0),
      },
      distributionByType: resourcesByType.map((row) => {
        const t = typeMap.get(row.resourceTypeId);
        return {
          resourceTypeId: row.resourceTypeId,
          name: t?.name || 'Unknown',
          category: t?.category || 'other',
          iconKey: t?.iconKey || 'box',
          status: t?.status || 'active',
          count: row._count.id,
        };
      }),
      recentMaintenance: recentMaintenance.map((m) => ({
        ...m,
        startDate: formatDate(m.startDate),
        costAmount: m.costAmount !== null ? Number(m.costAmount) : null,
      })),
      upcomingBlocks: upcomingBlocks.map((b) => ({
        ...b,
        blockDate: formatDate(b.blockDate),
        startTime: formatTime(b.startTime),
        endTime: formatTime(b.endTime),
        recurrenceEndDate: b.recurrenceEndDate ? formatDate(b.recurrenceEndDate) : null,
        isOngoing: Boolean(b.isRecurring && !b.recurrenceEndDate),
      })),
    };
  }
}
