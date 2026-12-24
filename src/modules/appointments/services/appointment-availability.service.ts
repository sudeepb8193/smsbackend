import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_addons_addonType,
  sms_branches_status,
  sms_customers_status,
  sms_organizations_status,
  sms_resources_status,
  sms_serviceRequiredResources_requirementLevel,
  sms_services_status,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AddonServiceMappingService } from '../../addons/services/addon-service-mapping.service';
import { ServicesService } from '../../services/services/services.service';
import {
  formatDate,
  formatTime,
  subtractIntervals,
  timeToMinutes,
} from '../../staff-scheduling/utils/time-range.util';
import {
  BookingContextAddonsQueryDto,
  BookingContextResourcesQueryDto,
  BookingContextServicesQueryDto,
  BookingContextStaffQueryDto,
  CheckAvailabilitySlotsDto,
} from '../dto/appointment-availability.dto';
import {
  assertValidDateString,
  assertValidTimeString,
  getLocalTodayDateStr,
  localDateTimeToUtc,
  minutesToTimeString,
  parseDateOnlyUtc,
  timeStringToMinutes,
  utcToLocalComponents,
} from '../utils/appointment-timezone.util';

export interface ValidatedAddonSnapshot {
  addonId: string;
  addonName: string;
  addonTypeSnapshot: sms_addons_addonType;
  quantity: number;
  priceAmountSnapshot: Prisma.Decimal;
  unitPriceNumber: number;
  durationMinutesSnapshot: number; // total extension minutes for this addon line (unitDuration * qty for service_addon, 0 for product_addon)
}

export interface ValidatedResourceAllocation {
  resourceId: string;
  resourceLabel: string;
  resourceTypeId: string;
  resourceTypeName: string;
  requirementLevel: sms_serviceRequiredResources_requirementLevel;
}

export interface ValidatedServiceLinePlan {
  sequenceOrder: number;
  serviceId: string;
  serviceName: string;
  staffId: string | null;
  staffName: string | null;
  scheduledStartTime: Date;
  scheduledEndTime: Date;
  startTimeLocal: string;
  endTimeLocal: string;
  baseServiceDurationMinutes: number;
  addonExtensionMinutes: number;
  durationMinutesSnapshot: number;
  priceAmountSnapshot: Prisma.Decimal;
  servicePriceNumber: number;
  addons: ValidatedAddonSnapshot[];
  resources: ValidatedResourceAllocation[];
}

export interface ValidatedBookingPlan {
  organizationId: string;
  branchId: string;
  branchName: string;
  timezone: string;
  currencyCode: string;
  currencyDecimalPlaces: number;
  appointmentDate: Date;
  appointmentDateStr: string;
  overallStartTime: Date;
  overallEndTime: Date;
  overallStartLocal: string;
  overallEndLocal: string;
  totalDurationMinutes: number;
  totalAmountNumber: number;
  lines: ValidatedServiceLinePlan[];
}

export interface BookingPlanServiceInput {
  serviceId: string;
  staffId?: string | null;
  preferredResourceId?: string | null;
  sequenceOrder?: number;
  scheduledStartTime?: string | null; // Optional HH:mm override for sequential gaps
  addons?: Array<{ addonId: string; quantity?: number }>;
}

type PrismaLike = PrismaService | Prisma.TransactionClient;

@Injectable()
export class AppointmentAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly servicesService: ServicesService,
    private readonly addonServiceMappingService: AddonServiceMappingService,
  ) {}

  /**
   * Resolves branch operating hours, holidays, schedule overrides, and booking policies.
   */
  async getBranchScheduleAndPolicy(
    db: PrismaLike,
    organizationId: string,
    branchId: string,
    dateStr: string,
  ) {
    const cleanDate = assertValidDateString(dateStr);
    const targetDate = parseDateOnlyUtc(cleanDate);
    const dayOfWeek = targetDate.getUTCDay();

    const [org, branch, orgSettings, branchSettings, branchOverride, branchHours, orgHours, holidays] =
      await Promise.all([
        db.sms_organizations.findFirst({
          where: { id: organizationId, deletedAt: null },
          select: { id: true, name: true, status: true },
        }),
        db.sms_branches.findFirst({
          where: { id: branchId, organizationId, deletedAt: null },
          select: {
            id: true,
            name: true,
            code: true,
            status: true,
            branchContact: { select: { phoneNumber: true, phoneCountryCode: true, email: true } },
          },
        }),
        db.sms_organizationSettings.findUnique({
          where: { organizationId },
          select: {
            timezone: true,
            currencyCode: true,
            currencyDecimalPlaces: true,
            appointmentConfirmationMode: true,
            noShowRiskWindowDays: true,
            noShowRiskThreshold: true,
          },
        }),
        db.sms_branchSettings.findUnique({
          where: { branchId },
        }),
        db.sms_branchScheduleOverrides.findUnique({
          where: { branchId_overrideDate: { branchId, overrideDate: targetDate } },
        }),
        db.sms_businessHours.findFirst({
          where: { organizationId, branchId, dayOfWeek, deletedAt: null },
        }),
        db.sms_businessHours.findFirst({
          where: { organizationId, branchId: null, dayOfWeek, deletedAt: null },
        }),
        db.sms_holidays.findMany({
          where: {
            organizationId,
            status: 'active',
            deletedAt: null,
            OR: [{ branchId }, { branchId: null }],
          },
          select: { name: true, holidayDate: true, isRecurringAnnually: true },
        }),
      ]);

    if (!org || org.status !== sms_organizations_status.active) {
      throw new BadRequestException({
        code: 'ORGANIZATION_INACTIVE',
        message: 'This salon organization is not currently active for bookings.',
      });
    }

    if (!branch) {
      throw new NotFoundException({
        code: 'BRANCH_NOT_FOUND',
        message: 'Branch not found in this organization.',
      });
    }

    if (branch.status !== sms_branches_status.active) {
      throw new BadRequestException({
        code: 'BRANCH_NOT_ACTIVE',
        message: `Branch "${branch.name}" is currently ${branch.status.replace('_', ' ')} and cannot accept appointments.`,
      });
    }

    const timezone = orgSettings?.timezone || 'Asia/Kolkata';
    const currencyCode = orgSettings?.currencyCode || 'INR';
    const currencyDecimalPlaces = orgSettings?.currencyDecimalPlaces ?? 2;

    const targetMonthDay = cleanDate.slice(5);
    const matchingHoliday = holidays.find((h) => {
      const hStr = formatDate(h.holidayDate);
      if (hStr === cleanDate) return true;
      return h.isRecurringAnnually && hStr.slice(5) === targetMonthDay;
    });

    let isOpen = true;
    let closedReason: string | null = null;
    let openMin = 9 * 60;
    let closeMin = 21 * 60;
    const breakIntervals: Array<{ startMin: number; endMin: number }> = [];

    if (matchingHoliday) {
      isOpen = false;
      closedReason = `Branch holiday: ${matchingHoliday.name}`;
    } else if (branchOverride) {
      if (branchOverride.isClosed) {
        isOpen = false;
        closedReason = branchOverride.reason
          ? `Branch closed: ${branchOverride.reason}`
          : 'Branch is closed on this date';
      } else if (branchOverride.openTime && branchOverride.closeTime) {
        openMin = timeToMinutes(branchOverride.openTime);
        closeMin = timeToMinutes(branchOverride.closeTime);
        isOpen = closeMin > openMin;
        if (!isOpen) closedReason = 'Branch override hours are invalid';
      }
    } else {
      const effectiveHours = branchHours || orgHours;
      if (effectiveHours) {
        if (!effectiveHours.isOpen || !effectiveHours.openTime || !effectiveHours.closeTime) {
          isOpen = false;
          closedReason = 'Branch is closed on this day of the week';
        } else {
          openMin = timeToMinutes(effectiveHours.openTime);
          closeMin = timeToMinutes(effectiveHours.closeTime);
          isOpen = closeMin > openMin;
          if (!isOpen) closedReason = 'Branch operating hours are closed';
          if (effectiveHours.breakStartTime && effectiveHours.breakEndTime) {
            const bs = timeToMinutes(effectiveHours.breakStartTime);
            const be = timeToMinutes(effectiveHours.breakEndTime);
            if (be > bs) {
              breakIntervals.push({ startMin: bs, endMin: be });
            }
          }
        }
      }
    }

    return {
      org,
      branch,
      timezone,
      currencyCode,
      currencyDecimalPlaces,
      targetDate,
      dateStr: cleanDate,
      dayOfWeek,
      isOpen,
      closedReason,
      openMin,
      closeMin,
      breakIntervals,
      orgSettings: {
        appointmentConfirmationMode: orgSettings?.appointmentConfirmationMode ?? 'auto',
        noShowRiskWindowDays: orgSettings?.noShowRiskWindowDays ?? 90,
        noShowRiskThreshold: orgSettings?.noShowRiskThreshold ?? 2,
      },
      branchSettings: {
        onlineBookingEnabled: branchSettings?.onlineBookingEnabled ?? true,
        maxConcurrentAppointments: branchSettings?.maxConcurrentAppointments ?? null,
        minBookingLeadMinutes: branchSettings?.minBookingLeadMinutes ?? 0,
        maxBookingAdvanceDays: branchSettings?.maxBookingAdvanceDays ?? 90,
        rescheduleCutoffMinutes: branchSettings?.rescheduleCutoffMinutes ?? 120,
        cancellationCutoffMinutes: branchSettings?.cancellationCutoffMinutes ?? 120,
        cancellationFeeAmount:
          branchSettings?.cancellationFeeAmount !== null &&
          branchSettings?.cancellationFeeAmount !== undefined
            ? Number(branchSettings.cancellationFeeAmount)
            : null,
        noShowGracePeriodMinutes: branchSettings?.noShowGracePeriodMinutes ?? 15,
        noShowFeeAmount:
          branchSettings?.noShowFeeAmount !== null &&
          branchSettings?.noShowFeeAmount !== undefined
            ? Number(branchSettings.noShowFeeAmount)
            : null,
        cancellationPolicyText: branchSettings?.cancellationPolicyText ?? null,
      },
    };
  }

  /**
   * Booking Context: Active services offered at a branch with effective price/duration & resource requirements.
   * Defaults to latest 5 active services; search uses pg_trgm / btree_gin indexes & bounded take.
   */
  async getBookingContextServices(
    organizationId: string,
    query: BookingContextServicesQueryDto,
  ) {
    const branch = await this.prisma.sms_branches.findFirst({
      where: { id: query.branchId, organizationId, deletedAt: null },
      select: { id: true, name: true, status: true },
    });
    if (!branch) {
      throw new NotFoundException('Branch not found in this organization.');
    }

    const q = query.search?.trim() || '';
    const take = q
      ? Math.min(Math.max(Number(query.limit) || 15, 1), 25)
      : Math.min(Math.max(Number(query.limit) || 5, 1), 25);
    const targetDate = query.date ? parseDateOnlyUtc(query.date) : new Date();

    const searchAndBranchFilters: Prisma.sms_servicesWhereInput[] = [
      {
        OR: [
          { serviceBranchAvailability: { none: {} } },
          {
            serviceBranchAvailability: {
              some: { branchId: query.branchId, isAvailable: true },
            },
          },
        ],
      },
    ];

    if (q) {
      if (q.length < 3) {
        searchAndBranchFilters.push({
          name: { startsWith: q, mode: 'insensitive' },
        });
      } else {
        searchAndBranchFilters.push({
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        });
      }
    }

    const services = await this.prisma.sms_services.findMany({
      where: {
        organizationId,
        deletedAt: null,
        status: sms_services_status.active,
        ...(query.channel === 'online_portal' ? { onlineBookingEnabled: true } : {}),
        AND: searchAndBranchFilters,
      },
      take,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        basePriceAmount: true,
        baseDurationMinutes: true,
        onlineBookingEnabled: true,
        category: { select: { id: true, name: true } },
        serviceRequiredResources: {
          select: {
            resourceTypeId: true,
            quantityRequired: true,
            requirementLevel: true,
            resourceType: { select: { id: true, name: true, category: true } },
          },
        },
        serviceBranchPricing: {
          where: { branchId: query.branchId },
          orderBy: { effectiveFrom: 'desc' },
          select: {
            priceAmount: true,
            durationOverrideMinutes: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
        },
      },
    });

    const targetDateStr = targetDate.toISOString().slice(0, 10);

    return services.map((s) => {
      const activeOverride = s.serviceBranchPricing.find((p) => {
        const from = p.effectiveFrom.toISOString().slice(0, 10);
        const to = p.effectiveTo ? p.effectiveTo.toISOString().slice(0, 10) : null;
        return from <= targetDateStr && (!to || to >= targetDateStr);
      });

      return {
        id: s.id,
        name: s.name,
        slug: s.slug,
        description: s.description,
        category: s.category,
        basePriceAmount: Number(s.basePriceAmount),
        baseDurationMinutes: s.baseDurationMinutes,
        effectivePriceAmount: activeOverride
          ? Number(activeOverride.priceAmount)
          : Number(s.basePriceAmount),
        effectiveDurationMinutes:
          activeOverride?.durationOverrideMinutes ?? s.baseDurationMinutes,
        onlineBookingEnabled: s.onlineBookingEnabled,
        requiredResources: s.serviceRequiredResources.map((r) => ({
          resourceTypeId: r.resourceTypeId,
          resourceTypeName: r.resourceType.name,
          category: r.resourceType.category,
          quantityRequired: r.quantityRequired,
          requirementLevel: r.requirementLevel,
        })),
      };
    });
  }

  /**
   * Booking Context: Eligible staff for a specific service at a branch (Module 05 + 06).
   */
  async getBookingContextStaff(
    organizationId: string,
    query: BookingContextStaffQueryDto,
  ) {
    const [service, staffLinks] = await Promise.all([
      this.prisma.sms_services.findFirst({
        where: { id: query.serviceId, organizationId, deletedAt: null },
        select: { id: true, baseDurationMinutes: true },
      }),
      this.prisma.sms_staffServices.findMany({
        where: {
          serviceId: query.serviceId,
          isActive: true,
          staff: {
            organizationId,
            deletedAt: null,
            employmentStatus: 'active',
            OR: [
              { homeBranchId: query.branchId },
              {
                staffBranchAssignments: {
                  some: {
                    branchId: query.branchId,
                    OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }],
                  },
                },
              },
            ],
          },
        },
        select: {
          id: true,
          durationOverrideMinutes: true,
          staff: {
            select: {
              id: true,
              fullName: true,
              employeeCode: true,
              profilePhotoUrl: true,
              homeBranchId: true,
              staffDesignations: {
                where: { isPrimary: true },
                select: { designationType: true, customLabel: true },
                take: 1,
              },
            },
          },
          staffServiceBranchOverrides: {
            where: { branchId: query.branchId },
            select: { isAvailable: true },
          },
        },
        orderBy: { staff: { fullName: 'asc' } },
      }),
    ]);

    if (!service) {
      throw new NotFoundException('Service not found in this organization.');
    }

    return staffLinks
      .filter((link) => {
        const override = link.staffServiceBranchOverrides[0];
        return !(override && !override.isAvailable);
      })
      .map((link) => ({
        id: link.staff.id,
        fullName: link.staff.fullName,
        employeeCode: link.staff.employeeCode,
        profilePhotoUrl: link.staff.profilePhotoUrl,
        primaryDesignation:
          link.staff.staffDesignations[0]?.customLabel ||
          link.staff.staffDesignations[0]?.designationType ||
          'Stylist',
        durationOverrideMinutes: link.durationOverrideMinutes,
        effectiveDurationMinutes:
          link.durationOverrideMinutes ?? service.baseDurationMinutes,
      }));
  }

  /**
   * Booking Context: Compatible and recommended add-ons for a service & branch (Module 13).
   */
  async getBookingContextAddons(
    organizationId: string,
    query: BookingContextAddonsQueryDto,
  ) {
    return this.addonServiceMappingService.getEligibleAddonsForService(organizationId, {
      serviceId: query.serviceId,
      branchId: query.branchId,
      channel: query.channel === 'online_portal' ? 'online' : 'pos',
      search: query.search,
    });
  }

  /**
   * Booking Context: Active physical resources matching a service's required resource types at a branch (Module 14).
   */
  async getBookingContextResources(
    organizationId: string,
    query: BookingContextResourcesQueryDto,
  ) {
    const reqs = await this.prisma.sms_serviceRequiredResources.findMany({
      where: {
        serviceId: query.serviceId,
        service: { organizationId, deletedAt: null },
      },
      select: {
        resourceTypeId: true,
        requirementLevel: true,
        quantityRequired: true,
        resourceType: { select: { id: true, name: true, category: true } },
      },
    });

    if (reqs.length === 0) {
      return { requiresResource: false, requirements: [], resources: [] };
    }

    const typeIds = reqs.map((r) => r.resourceTypeId);
    const resources = await this.prisma.sms_resources.findMany({
      where: {
        organizationId,
        branchId: query.branchId,
        resourceTypeId: { in: typeIds },
        deletedAt: null,
        status: sms_resources_status.active,
      },
      select: {
        id: true,
        label: true,
        capacity: true,
        resourceTypeId: true,
        resourceType: { select: { id: true, name: true, category: true } },
      },
      orderBy: [{ resourceType: { name: 'asc' } }, { label: 'asc' }],
    });

    return {
      requiresResource: true,
      requirements: reqs.map((r) => ({
        resourceTypeId: r.resourceTypeId,
        resourceTypeName: r.resourceType.name,
        category: r.resourceType.category,
        requirementLevel: r.requirementLevel,
        quantityRequired: r.quantityRequired,
      })),
      resources,
    };
  }

  /**
   * Computes a single staff member's free minute-intervals [startMin, endMin) on `dateStr` at `branchId`
   * directly from weekly schedules, overrides, approved leave, blocked time, and active appointments.
   */
  private async getStaffFreeIntervalsForDate(
    db: PrismaLike,
    params: {
      organizationId: string;
      branchId: string;
      staffId: string;
      targetDate: Date;
      dateStr: string;
      dayOfWeek: number;
      timezone: string;
      branchOpenMin: number;
      branchCloseMin: number;
      branchBreaks: Array<{ startMin: number; endMin: number }>;
      excludeAppointmentId?: string;
    },
  ): Promise<{
    isAvailable: boolean;
    reasons: string[];
    freeIntervals: Array<{ startMin: number; endMin: number }>;
  }> {
    const staff = await db.sms_staff.findFirst({
      where: {
        id: params.staffId,
        organizationId: params.organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        fullName: true,
        employmentStatus: true,
        homeBranchId: true,
        staffBranchAssignments: {
          where: {
            branchId: params.branchId,
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: params.targetDate } }],
          },
          select: { branchId: true },
        },
      },
    });

    if (!staff) {
      return {
        isAvailable: false,
        reasons: ['Selected staff member was not found'],
        freeIntervals: [],
      };
    }

    if (staff.employmentStatus !== 'active') {
      return {
        isAvailable: false,
        reasons: [`Staff member "${staff.fullName}" is ${staff.employmentStatus}`],
        freeIntervals: [],
      };
    }

    const assignedToBranch =
      staff.homeBranchId === params.branchId ||
      staff.staffBranchAssignments.length > 0;
    if (!assignedToBranch) {
      return {
        isAvailable: false,
        reasons: [`Staff member "${staff.fullName}" is not assigned to this branch`],
        freeIntervals: [],
      };
    }

    const [weeklySchedule, override, leave, blocks, existingApptLines] =
      await Promise.all([
        db.sms_staffWeeklySchedules.findFirst({
          where: {
            staffId: params.staffId,
            dayOfWeek: params.dayOfWeek,
            effectiveFrom: { lte: params.targetDate },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: params.targetDate } }],
          },
          include: { shiftTemplate: true },
          orderBy: { effectiveFrom: 'desc' },
        }),
        db.sms_staffScheduleOverrides.findFirst({
          where: {
            staffId: params.staffId,
            overrideDate: params.targetDate,
            approvalStatus: 'approved',
          },
        }),
        db.sms_staffLeaveRequests.findFirst({
          where: {
            staffId: params.staffId,
            status: 'approved',
            startDate: { lte: params.targetDate },
            endDate: { gte: params.targetDate },
          },
          include: { leaveType: { select: { name: true } } },
        }),
        db.sms_staffBlockedTime.findMany({
          where: {
            staffId: params.staffId,
            branchId: params.branchId,
            OR: [{ blockDate: params.targetDate }, { isRecurring: true }],
          },
        }),
        db.sms_appointmentServices.findMany({
          where: {
            organizationId: params.organizationId,
            staffId: params.staffId,
            isActiveBooking: true,
            ...(params.excludeAppointmentId
              ? { appointmentId: { not: params.excludeAppointmentId } }
              : {}),
            appointment: {
              appointmentDate: params.targetDate,
              status: {
                in: ['pending', 'confirmed', 'checked_in', 'in_progress'],
              },
            },
          },
          select: {
            scheduledStartTime: true,
            scheduledEndTime: true,
          },
        }),
      ]);

    let isWorking = weeklySchedule ? weeklySchedule.isWorking : false;
    let baseStartMin = 0;
    let baseEndMin = 0;
    const busyIntervals: Array<{ startMin: number; endMin: number }> = [
      ...params.branchBreaks,
    ];

    if (weeklySchedule && weeklySchedule.isWorking) {
      if (weeklySchedule.shiftTemplate) {
        baseStartMin = timeToMinutes(weeklySchedule.shiftTemplate.startTime);
        baseEndMin = timeToMinutes(weeklySchedule.shiftTemplate.endTime);
        if (
          weeklySchedule.shiftTemplate.breakStartTime &&
          weeklySchedule.shiftTemplate.breakEndTime
        ) {
          busyIntervals.push({
            startMin: timeToMinutes(weeklySchedule.shiftTemplate.breakStartTime),
            endMin: timeToMinutes(weeklySchedule.shiftTemplate.breakEndTime),
          });
        }
      } else if (weeklySchedule.customStartTime && weeklySchedule.customEndTime) {
        baseStartMin = timeToMinutes(weeklySchedule.customStartTime);
        baseEndMin = timeToMinutes(weeklySchedule.customEndTime);
        if (
          weeklySchedule.customBreakStartTime &&
          weeklySchedule.customBreakEndTime
        ) {
          busyIntervals.push({
            startMin: timeToMinutes(weeklySchedule.customBreakStartTime),
            endMin: timeToMinutes(weeklySchedule.customBreakEndTime),
          });
        }
      }
    }

    const reasons: string[] = [];

    if (override) {
      if (override.overrideType === 'day_off') {
        isWorking = false;
        reasons.push(`Staff has an approved day off (${override.reason})`);
      } else if (override.overrideType === 'extra_shift') {
        isWorking = true;
        baseStartMin = timeToMinutes(override.startTime);
        baseEndMin = timeToMinutes(override.endTime);
      } else if (override.overrideType === 'shift_change') {
        isWorking = true;
        baseStartMin = timeToMinutes(override.startTime);
        baseEndMin = timeToMinutes(override.endTime);
      } else if (override.overrideType === 'early_leave') {
        baseEndMin = timeToMinutes(override.endTime);
      } else if (override.overrideType === 'late_arrival') {
        baseStartMin = timeToMinutes(override.startTime);
      }
    }

    if (!isWorking) {
      if (reasons.length === 0) {
        reasons.push(`Staff member "${staff.fullName}" is not scheduled to work on this day`);
      }
      return { isAvailable: false, reasons, freeIntervals: [] };
    }

    if (leave) {
      if (!leave.isHalfDay) {
        return {
          isAvailable: false,
          reasons: [
            `Staff member "${staff.fullName}" is on approved leave (${leave.leaveType?.name || 'Leave'})`,
          ],
          freeIntervals: [],
        };
      }
      if (leave.halfDayPeriod === 'morning') {
        busyIntervals.push({ startMin: 0, endMin: 13 * 60 });
      } else {
        busyIntervals.push({ startMin: 13 * 60, endMin: 24 * 60 });
      }
    }

    for (const b of blocks) {
      let applies = false;
      if (formatDate(b.blockDate) === params.dateStr) {
        applies = true;
      } else if (b.isRecurring) {
        const blockStart = parseDateOnlyUtc(formatDate(b.blockDate));
        const recEnd = b.recurrenceEndDate
          ? parseDateOnlyUtc(formatDate(b.recurrenceEndDate))
          : null;
        if (
          params.targetDate >= blockStart &&
          (!recEnd || params.targetDate <= recEnd) &&
          blockStart.getUTCDay() === params.dayOfWeek
        ) {
          applies = true;
        }
      }
      if (applies) {
        busyIntervals.push({
          startMin: timeToMinutes(b.startTime),
          endMin: timeToMinutes(b.endTime),
        });
      }
    }

    for (const line of existingApptLines) {
      const sLocal = utcToLocalComponents(line.scheduledStartTime, params.timezone);
      const eLocal = utcToLocalComponents(line.scheduledEndTime, params.timezone);
      busyIntervals.push({
        startMin: sLocal.minutesFromMidnight,
        endMin: eLocal.minutesFromMidnight,
      });
    }

    // Clamp working hours inside branch operating hours
    const effectiveStart = Math.max(baseStartMin, params.branchOpenMin);
    const effectiveEnd = Math.min(baseEndMin, params.branchCloseMin);
    if (effectiveEnd <= effectiveStart) {
      return {
        isAvailable: false,
        reasons: ['Staff shift falls outside branch operating hours'],
        freeIntervals: [],
      };
    }

    const freeIntervals = subtractIntervals(effectiveStart, effectiveEnd, busyIntervals);
    if (freeIntervals.length === 0) {
      reasons.push(`Staff member "${staff.fullName}" has no remaining open slots on this date`);
    }

    return {
      isAvailable: freeIntervals.length > 0,
      reasons,
      freeIntervals,
    };
  }

  private intervalContains(
    intervals: Array<{ startMin: number; endMin: number }>,
    reqStart: number,
    reqEnd: number,
  ): boolean {
    return intervals.some((i) => i.startMin <= reqStart && i.endMin >= reqEnd);
  }

  /**
   * Resolves compatible add-on snapshots & total extension minutes for a single service line.
   */
  private async resolveServiceAndAddons(
    db: PrismaLike,
    params: {
      organizationId: string;
      branchId: string;
      serviceId: string;
      targetDate: Date;
      channel: 'staff_desk' | 'online_portal';
      addons?: Array<{ addonId: string; quantity?: number }>;
    },
  ) {
    const service = await db.sms_services.findFirst({
      where: {
        id: params.serviceId,
        organizationId: params.organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        status: true,
        onlineBookingEnabled: true,
        basePriceAmount: true,
        baseDurationMinutes: true,
        serviceRequiredResources: {
          select: {
            resourceTypeId: true,
            quantityRequired: true,
            requirementLevel: true,
            resourceType: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!service) {
      throw new NotFoundException({
        code: 'SERVICE_NOT_FOUND',
        message: 'One or more selected services do not exist in this organization.',
      });
    }

    if (service.status !== sms_services_status.active) {
      throw new BadRequestException({
        code: 'SERVICE_UNAVAILABLE',
        message: `Service "${service.name}" is currently ${service.status} and cannot be booked.`,
      });
    }

    if (params.channel === 'online_portal' && !service.onlineBookingEnabled) {
      throw new BadRequestException({
        code: 'SERVICE_NOT_ONLINE_BOOKABLE',
        message: `Service "${service.name}" is not enabled for online portal booking.`,
      });
    }

    const [explicitAvail, restrictionCount] = await Promise.all([
      db.sms_serviceBranchAvailability.findUnique({
        where: {
          serviceId_branchId: { serviceId: params.serviceId, branchId: params.branchId },
        },
        select: { isAvailable: true },
      }),
      db.sms_serviceBranchAvailability.count({
        where: { serviceId: params.serviceId },
      }),
    ]);

    const branchAllowed = explicitAvail ? explicitAvail.isAvailable : restrictionCount === 0;
    if (!branchAllowed) {
      throw new BadRequestException({
        code: 'SERVICE_NOT_OFFERED_AT_BRANCH',
        message: `Service "${service.name}" is not offered at the selected branch.`,
      });
    }

    const effectivePricing = await this.servicesService.resolveEffectivePrice(
      params.serviceId,
      params.branchId,
      params.targetDate,
    );

    const validatedAddons: ValidatedAddonSnapshot[] = [];
    let addonExtensionMinutes = 0;

    if (params.addons && params.addons.length > 0) {
      const eligibleResult =
        await this.addonServiceMappingService.getEligibleAddonsForService(
          params.organizationId,
          {
            serviceId: params.serviceId,
            branchId: params.branchId,
            channel: params.channel === 'online_portal' ? 'online' : 'pos',
          },
        );
      const eligibleMap = new Map(eligibleResult.items.map((a) => [a.id, a]));

      for (const reqAddon of params.addons) {
        const eligible = eligibleMap.get(reqAddon.addonId);
        if (!eligible) {
          throw new BadRequestException({
            code: 'INCOMPATIBLE_ADDON',
            message: `Selected add-on is not compatible or unavailable for "${service.name}" at this branch.`,
          });
        }
        const qty = Math.max(1, Math.floor(reqAddon.quantity ?? 1));
        const unitDuration =
          eligible.addonType === sms_addons_addonType.service_addon
            ? eligible.durationMinutes ?? 0
            : 0;
        const extMins = unitDuration * qty;
        addonExtensionMinutes += extMins;

        validatedAddons.push({
          addonId: eligible.id,
          addonName: eligible.name,
          addonTypeSnapshot: eligible.addonType,
          quantity: qty,
          priceAmountSnapshot: new Prisma.Decimal(eligible.priceAmount.toFixed(2)),
          unitPriceNumber: eligible.priceAmount,
          durationMinutesSnapshot: extMins,
        });
      }
    }

    return {
      service,
      effectivePriceNumber: effectivePricing.priceAmount,
      baseDurationMinutes: effectivePricing.durationMinutes,
      addonExtensionMinutes,
      validatedAddons,
    };
  }

  /**
   * Resolves and validates eligible staff (and staff duration override) for a service at a branch.
   */
  private async resolveEligibleStaffForService(
    db: PrismaLike,
    params: {
      organizationId: string;
      branchId: string;
      serviceId: string;
      serviceName: string;
      staffId?: string | null;
      baseServiceDurationMinutes: number;
      targetDate: Date;
    },
  ): Promise<
    Array<{
      staffId: string;
      fullName: string;
      effectiveServiceDurationMinutes: number;
    }>
  > {
    const links = await db.sms_staffServices.findMany({
      where: {
        serviceId: params.serviceId,
        isActive: true,
        ...(params.staffId ? { staffId: params.staffId } : {}),
        staff: {
          organizationId: params.organizationId,
          deletedAt: null,
          employmentStatus: 'active',
          OR: [
            { homeBranchId: params.branchId },
            {
              staffBranchAssignments: {
                some: {
                  branchId: params.branchId,
                  OR: [{ effectiveTo: null }, { effectiveTo: { gte: params.targetDate } }],
                },
              },
            },
          ],
        },
      },
      select: {
        staffId: true,
        durationOverrideMinutes: true,
        staff: { select: { id: true, fullName: true } },
        staffServiceBranchOverrides: {
          where: { branchId: params.branchId },
          select: { isAvailable: true },
        },
      },
      orderBy: { staff: { fullName: 'asc' } },
    });

    const eligible = links
      .filter((l) => !(l.staffServiceBranchOverrides[0] && !l.staffServiceBranchOverrides[0].isAvailable))
      .map((l) => ({
        staffId: l.staffId,
        fullName: l.staff.fullName,
        effectiveServiceDurationMinutes:
          l.durationOverrideMinutes ?? params.baseServiceDurationMinutes,
      }));

    if (params.staffId && eligible.length === 0) {
      throw new BadRequestException({
        code: 'STAFF_NOT_ELIGIBLE_FOR_SERVICE',
        message: `Selected staff member is not eligible or active to perform "${params.serviceName}" at this branch.`,
      });
    }

    return eligible;
  }

  /**
   * Checks & allocates physical resources for a specific line-item time window [startUtc, endUtc).
   */
  private async allocateResourcesForWindow(
    db: PrismaLike,
    params: {
      organizationId: string;
      branchId: string;
      serviceName: string;
      requiredResources: Array<{
        resourceTypeId: string;
        quantityRequired: number;
        requirementLevel: sms_serviceRequiredResources_requirementLevel;
        resourceType: { id: string; name: string };
      }>;
      preferredResourceId?: string | null;
      startUtc: Date;
      endUtc: Date;
      startMin: number;
      endMin: number;
      targetDate: Date;
      dateStr: string;
      dayOfWeek: number;
      excludeAppointmentId?: string;
    },
  ): Promise<{
    satisfied: boolean;
    reason: string | null;
    allocations: ValidatedResourceAllocation[];
  }> {
    if (params.requiredResources.length === 0) {
      if (params.preferredResourceId) {
        return {
          satisfied: false,
          reason: `Service "${params.serviceName}" does not require or accept physical resource reservations.`,
          allocations: [],
        };
      }
      return { satisfied: true, reason: null, allocations: [] };
    }

    const typeIds = params.requiredResources.map((r) => r.resourceTypeId);
    const branchResources = await db.sms_resources.findMany({
      where: {
        organizationId: params.organizationId,
        branchId: params.branchId,
        resourceTypeId: { in: typeIds },
        deletedAt: null,
      },
      select: {
        id: true,
        label: true,
        capacity: true,
        status: true,
        resourceTypeId: true,
      },
      orderBy: { label: 'asc' },
    });

    const activeResources = branchResources.filter(
      (r) => r.status === sms_resources_status.active,
    );

    if (params.preferredResourceId) {
      const requested = branchResources.find((r) => r.id === params.preferredResourceId);
      if (!requested) {
        return {
          satisfied: false,
          reason: `Requested resource is unavailable or incompatible with "${params.serviceName}" at this branch.`,
          allocations: [],
        };
      }
      if (requested.status === sms_resources_status.under_maintenance) {
        return {
          satisfied: false,
          reason: `Requested resource "${requested.label}" is currently Under Maintenance.`,
          allocations: [],
        };
      }
      if (requested.status !== sms_resources_status.active) {
        return {
          satisfied: false,
          reason: `Requested resource "${requested.label}" is retired and cannot be booked.`,
          allocations: [],
        };
      }
    }

    const activeResourceIds = activeResources.map((r) => r.id);
    const [blocks, overlappingBookings] =
      activeResourceIds.length > 0
        ? await Promise.all([
            db.sms_resourceBlockedTime.findMany({
              where: {
                branchId: params.branchId,
                resourceId: { in: activeResourceIds },
                OR: [{ blockDate: params.targetDate }, { isRecurring: true }],
              },
            }),
            db.sms_appointmentResourceBookings.findMany({
              where: {
                organizationId: params.organizationId,
                branchId: params.branchId,
                resourceId: { in: activeResourceIds },
                isActiveBooking: true,
                isReleased: false,
                startTime: { lt: params.endUtc },
                endTime: { gt: params.startUtc },
                ...(params.excludeAppointmentId
                  ? {
                      appointmentService: {
                        appointmentId: { not: params.excludeAppointmentId },
                      },
                    }
                  : {}),
              },
              select: { resourceId: true },
            }),
          ])
        : [[], []];

    const occupiedCountByRes = new Map<string, number>();
    for (const b of overlappingBookings) {
      occupiedCountByRes.set(b.resourceId, (occupiedCountByRes.get(b.resourceId) || 0) + 1);
    }

    const allocations: ValidatedResourceAllocation[] = [];

    for (const req of params.requiredResources) {
      const candidates = activeResources.filter((r) => {
        if (r.resourceTypeId !== req.resourceTypeId) return false;
        const isBlocked = blocks.some((blk) => {
          if (blk.resourceId !== r.id) return false;
          const bStart = timeToMinutes(blk.startTime);
          const bEnd = timeToMinutes(blk.endTime);
          if (!(params.startMin < bEnd && params.endMin > bStart)) return false;

          const blkDateStr = formatDate(blk.blockDate);
          if (blkDateStr === params.dateStr) return true;
          if (!blk.isRecurring) return false;
          const blkStartDate = parseDateOnlyUtc(blkDateStr);
          if (params.targetDate < blkStartDate) return false;
          if (blk.recurrenceEndDate) {
            const recEnd = parseDateOnlyUtc(formatDate(blk.recurrenceEndDate));
            if (params.targetDate > recEnd) return false;
          }
          return blkStartDate.getUTCDay() === params.dayOfWeek;
        });
        if (isBlocked) return false;
        const occupied = occupiedCountByRes.get(r.id) || 0;
        return r.capacity - occupied > 0;
      });

      // Sort preferred resource first
      candidates.sort((a, b) => {
        if (params.preferredResourceId) {
          if (a.id === params.preferredResourceId) return -1;
          if (b.id === params.preferredResourceId) return 1;
        }
        const remA = a.capacity - (occupiedCountByRes.get(a.id) || 0);
        const remB = b.capacity - (occupiedCountByRes.get(b.id) || 0);
        if (remB !== remA) return remB - remA;
        return a.label.localeCompare(b.label);
      });

      if (params.preferredResourceId) {
        const prefMatchesType = activeResources.some(
          (r) => r.id === params.preferredResourceId && r.resourceTypeId === req.resourceTypeId,
        );
        if (prefMatchesType && !candidates.some((c) => c.id === params.preferredResourceId)) {
          return {
            satisfied: false,
            reason: `Requested resource is already reserved or blocked for "${params.serviceName}" at this time.`,
            allocations: [],
          };
        }
      }

      let allocatedForReq = 0;
      for (const cand of candidates) {
        if (allocatedForReq >= req.quantityRequired) break;
        const remaining = cand.capacity - (occupiedCountByRes.get(cand.id) || 0);
        if (remaining <= 0) continue;
        // Reserve 1 booking row per unit needed (or 1 resource booking per resource unit)
        const unitsToTake = Math.min(remaining, req.quantityRequired - allocatedForReq);
        for (let u = 0; u < unitsToTake; u++) {
          allocations.push({
            resourceId: cand.id,
            resourceLabel: cand.label,
            resourceTypeId: req.resourceTypeId,
            resourceTypeName: req.resourceType.name,
            requirementLevel: req.requirementLevel,
          });
          occupiedCountByRes.set(cand.id, (occupiedCountByRes.get(cand.id) || 0) + 1);
          allocatedForReq++;
        }
      }

      if (
        allocatedForReq < req.quantityRequired &&
        req.requirementLevel === sms_serviceRequiredResources_requirementLevel.required
      ) {
        return {
          satisfied: false,
          reason: `No available "${req.resourceType.name}" resource for "${params.serviceName}" at the requested time.`,
          allocations: [],
        };
      }
    }

    return { satisfied: true, reason: null, allocations };
  }

  /**
   * Centralized live slot search across all 16 availability constraints.
   */
  async findAvailableSlots(
    organizationId: string,
    dto: CheckAvailabilitySlotsDto,
  ) {
    const channel = dto.channel ?? 'staff_desk';
    const stepMinutes = dto.slotIntervalMinutes ?? 15;
    const ctx = await this.getBranchScheduleAndPolicy(
      this.prisma,
      organizationId,
      dto.branchId,
      dto.date,
    );

    if (channel === 'online_portal' && !ctx.branchSettings.onlineBookingEnabled) {
      const contactPhone = ctx.branch.branchContact?.phoneNumber
        ? `${ctx.branch.branchContact.phoneCountryCode || ''} ${ctx.branch.branchContact.phoneNumber}`.trim()
        : null;
      return {
        branchId: dto.branchId,
        branchName: ctx.branch.name,
        date: ctx.dateStr,
        timezone: ctx.timezone,
        onlineBookingPaused: true,
        isBookable: false,
        message: contactPhone
          ? `Online booking is currently paused for ${ctx.branch.name}. Please call the branch directly at ${contactPhone} to schedule.`
          : `Online booking is currently paused for ${ctx.branch.name}. Please contact the branch directly to schedule.`,
        branchContact: ctx.branch.branchContact || null,
        totalDurationMinutes: 0,
        estimatedTotalAmount: 0,
        serviceBreakdown: [],
        slots: [],
      };
    }

    // Advance booking & lead time validation
    const now = new Date();
    const todayLocalStr = getLocalTodayDateStr(ctx.timezone, now);
    if (ctx.dateStr < todayLocalStr) {
      return {
        branchId: dto.branchId,
        branchName: ctx.branch.name,
        date: ctx.dateStr,
        timezone: ctx.timezone,
        onlineBookingPaused: false,
        isBookable: false,
        message: 'Cannot search availability for a past date.',
        totalDurationMinutes: 0,
        estimatedTotalAmount: 0,
        serviceBreakdown: [],
        slots: [],
      };
    }

    const daysDiff = Math.round(
      (parseDateOnlyUtc(ctx.dateStr).getTime() -
        parseDateOnlyUtc(todayLocalStr).getTime()) /
        86400000,
    );
    if (
      channel === 'online_portal' &&
      daysDiff > ctx.branchSettings.maxBookingAdvanceDays
    ) {
      return {
        branchId: dto.branchId,
        branchName: ctx.branch.name,
        date: ctx.dateStr,
        timezone: ctx.timezone,
        onlineBookingPaused: false,
        isBookable: false,
        message: `Online bookings can only be made up to ${ctx.branchSettings.maxBookingAdvanceDays} days in advance.`,
        totalDurationMinutes: 0,
        estimatedTotalAmount: 0,
        serviceBreakdown: [],
        slots: [],
      };
    }

    if (!ctx.isOpen) {
      return {
        branchId: dto.branchId,
        branchName: ctx.branch.name,
        date: ctx.dateStr,
        timezone: ctx.timezone,
        onlineBookingPaused: false,
        isBookable: false,
        message: ctx.closedReason || 'Branch is closed on this date.',
        totalDurationMinutes: 0,
        estimatedTotalAmount: 0,
        serviceBreakdown: [],
        slots: [],
      };
    }

    // Resolve services, add-ons, and eligible staff pools
    const resolvedItems: Array<{
      index: number;
      serviceId: string;
      serviceName: string;
      effectivePriceNumber: number;
      addonExtensionMinutes: number;
      addons: ValidatedAddonSnapshot[];
      requiredResources: Array<{
        resourceTypeId: string;
        quantityRequired: number;
        requirementLevel: sms_serviceRequiredResources_requirementLevel;
        resourceType: { id: string; name: string };
      }>;
      preferredResourceId: string | null;
      requestedStaffId: string | null;
      staffPool: Array<{
        staffId: string;
        fullName: string;
        effectiveServiceDurationMinutes: number;
        freeIntervals: Array<{ startMin: number; endMin: number }>;
      }>;
    }> = [];

    const staffIntervalCache = new Map<
      string,
      { isAvailable: boolean; reasons: string[]; freeIntervals: Array<{ startMin: number; endMin: number }> }
    >();

    for (let i = 0; i < dto.services.length; i++) {
      const item = dto.services[i];
      const svcResolved = await this.resolveServiceAndAddons(this.prisma, {
        organizationId,
        branchId: dto.branchId,
        serviceId: item.serviceId,
        targetDate: ctx.targetDate,
        channel,
        addons: item.addons,
      });

      const eligibleStaff = await this.resolveEligibleStaffForService(this.prisma, {
        organizationId,
        branchId: dto.branchId,
        serviceId: item.serviceId,
        serviceName: svcResolved.service.name,
        staffId: item.staffId,
        baseServiceDurationMinutes: svcResolved.baseDurationMinutes,
        targetDate: ctx.targetDate,
      });

      if (eligibleStaff.length === 0) {
        return {
          branchId: dto.branchId,
          branchName: ctx.branch.name,
          date: ctx.dateStr,
          timezone: ctx.timezone,
          onlineBookingPaused: false,
          isBookable: false,
          message: `No eligible staff members are assigned to perform "${svcResolved.service.name}" at ${ctx.branch.name}.`,
          totalDurationMinutes: 0,
          estimatedTotalAmount: 0,
          serviceBreakdown: [],
          slots: [],
        };
      }

      const staffPool: typeof resolvedItems[number]['staffPool'] = [];
      const staffFailReasons: string[] = [];

      for (const st of eligibleStaff) {
        let avail = staffIntervalCache.get(st.staffId);
        if (!avail) {
          avail = await this.getStaffFreeIntervalsForDate(this.prisma, {
            organizationId,
            branchId: dto.branchId,
            staffId: st.staffId,
            targetDate: ctx.targetDate,
            dateStr: ctx.dateStr,
            dayOfWeek: ctx.dayOfWeek,
            timezone: ctx.timezone,
            branchOpenMin: ctx.openMin,
            branchCloseMin: ctx.closeMin,
            branchBreaks: ctx.breakIntervals,
            excludeAppointmentId: dto.excludeAppointmentId,
          });
          staffIntervalCache.set(st.staffId, avail);
        }
        if (avail.isAvailable && avail.freeIntervals.length > 0) {
          staffPool.push({
            ...st,
            freeIntervals: avail.freeIntervals,
          });
        } else {
          staffFailReasons.push(...avail.reasons);
        }
      }

      if (staffPool.length === 0) {
        return {
          branchId: dto.branchId,
          branchName: ctx.branch.name,
          date: ctx.dateStr,
          timezone: ctx.timezone,
          onlineBookingPaused: false,
          isBookable: false,
          message:
            staffFailReasons[0] ||
            `No eligible staff available for "${svcResolved.service.name}" on ${ctx.dateStr}.`,
          totalDurationMinutes: 0,
          estimatedTotalAmount: 0,
          serviceBreakdown: [],
          slots: [],
        };
      }

      resolvedItems.push({
        index: i,
        serviceId: svcResolved.service.id,
        serviceName: svcResolved.service.name,
        effectivePriceNumber: svcResolved.effectivePriceNumber,
        addonExtensionMinutes: svcResolved.addonExtensionMinutes,
        addons: svcResolved.validatedAddons,
        requiredResources: svcResolved.service.serviceRequiredResources,
        preferredResourceId: item.preferredResourceId ?? null,
        requestedStaffId: item.staffId ?? null,
        staffPool,
      });
    }

    // Load active branch appointments for maxConcurrentAppointments if configured
    const concurrentAppointments = ctx.branchSettings.maxConcurrentAppointments
      ? await this.prisma.sms_appointments.findMany({
          where: {
            organizationId,
            branchId: dto.branchId,
            appointmentDate: ctx.targetDate,
            status: { in: ['pending', 'confirmed', 'checked_in', 'in_progress'] },
            ...(dto.excludeAppointmentId ? { id: { not: dto.excludeAppointmentId } } : {}),
          },
          select: { startTime: true, endTime: true },
        })
      : [];

    const nowPlusLeadMs =
      now.getTime() +
      (channel === 'online_portal' ? ctx.branchSettings.minBookingLeadMinutes : 0) * 60000;

    const slots: Array<{
      startTime: string;
      endTime: string;
      totalDurationMinutes: number;
      lineItems: Array<{
        sequenceOrder: number;
        serviceId: string;
        serviceName: string;
        staffId: string;
        staffName: string;
        startTime: string;
        endTime: string;
        durationMinutes: number;
        resources: Array<{ resourceId: string; resourceLabel: string; resourceTypeName: string }>;
      }>;
    }> = [];

    for (
      let candidateStart = ctx.openMin;
      candidateStart < ctx.closeMin;
      candidateStart += stepMinutes
    ) {
      const candidateStartUtc = localDateTimeToUtc(
        ctx.dateStr,
        minutesToTimeString(candidateStart),
        ctx.timezone,
      );
      if (candidateStartUtc.getTime() < nowPlusLeadMs) {
        continue;
      }

      let cursorMin = candidateStart;
      let slotPossible = true;
      const linePlans: typeof slots[number]['lineItems'] = [];
      const claimedStaffBusy = new Map<string, Array<{ startMin: number; endMin: number }>>();
      // Track virtual resource occupancy within this same candidate multi-service visit
      const virtualResourceExtraBusy: Array<{ resourceId: string; startMin: number; endMin: number }> = [];

      for (const item of resolvedItems) {
        let matchedStaff: (typeof item.staffPool)[number] | null = null;
        let lineDuration = 0;

        for (const st of item.staffPool) {
          const dur = st.effectiveServiceDurationMinutes + item.addonExtensionMinutes;
          const lineEnd = cursorMin + dur;
          if (lineEnd > ctx.closeMin) continue;
          if (!this.intervalContains(st.freeIntervals, cursorMin, lineEnd)) continue;

          // Check no self-overlap within the same multi-service appointment if same staff picked twice
          const alreadyClaimed = claimedStaffBusy.get(st.staffId) || [];
          const overlapsSelf = alreadyClaimed.some(
            (c) => cursorMin < c.endMin && lineEnd > c.startMin,
          );
          if (overlapsSelf) continue;

          matchedStaff = st;
          lineDuration = dur;
          break;
        }

        if (!matchedStaff) {
          slotPossible = false;
          break;
        }

        const lineEndMin = cursorMin + lineDuration;
        const lineStartStr = minutesToTimeString(cursorMin);
        const lineEndStr = minutesToTimeString(lineEndMin);
        const lineStartUtc = localDateTimeToUtc(ctx.dateStr, lineStartStr, ctx.timezone);
        const lineEndUtc = localDateTimeToUtc(ctx.dateStr, lineEndStr, ctx.timezone);

        // Check resource availability for this line item
        const resAlloc = await this.allocateResourcesForWindow(this.prisma, {
          organizationId,
          branchId: dto.branchId,
          serviceName: item.serviceName,
          requiredResources: item.requiredResources,
          preferredResourceId: item.preferredResourceId,
          startUtc: lineStartUtc,
          endUtc: lineEndUtc,
          startMin: cursorMin,
          endMin: lineEndMin,
          targetDate: ctx.targetDate,
          dateStr: ctx.dateStr,
          dayOfWeek: ctx.dayOfWeek,
          excludeAppointmentId: dto.excludeAppointmentId,
        });

        if (!resAlloc.satisfied) {
          slotPossible = false;
          break;
        }

        // Check intra-appointment resource clash when two sequential services use the same 1-capacity resource
        // (sequential services don't overlap in time, so this only guards parallel/overlapping edge cases)
        for (const alloc of resAlloc.allocations) {
          virtualResourceExtraBusy.push({
            resourceId: alloc.resourceId,
            startMin: cursorMin,
            endMin: lineEndMin,
          });
        }

        const staffClaims = claimedStaffBusy.get(matchedStaff.staffId) || [];
        staffClaims.push({ startMin: cursorMin, endMin: lineEndMin });
        claimedStaffBusy.set(matchedStaff.staffId, staffClaims);

        linePlans.push({
          sequenceOrder: item.index + 1,
          serviceId: item.serviceId,
          serviceName: item.serviceName,
          staffId: matchedStaff.staffId,
          staffName: matchedStaff.fullName,
          startTime: lineStartStr,
          endTime: lineEndStr,
          durationMinutes: lineDuration,
          resources: resAlloc.allocations.map((a) => ({
            resourceId: a.resourceId,
            resourceLabel: a.resourceLabel,
            resourceTypeName: a.resourceTypeName,
          })),
        });

        cursorMin = lineEndMin;
      }

      if (!slotPossible) continue;

      if (ctx.branchSettings.maxConcurrentAppointments) {
        const overallEndUtc = localDateTimeToUtc(
          ctx.dateStr,
          minutesToTimeString(cursorMin),
          ctx.timezone,
        );
        const concurrentCount = concurrentAppointments.filter(
          (a) => candidateStartUtc < a.endTime && overallEndUtc > a.startTime,
        ).length;
        if (concurrentCount >= ctx.branchSettings.maxConcurrentAppointments) {
          continue;
        }
      }

      slots.push({
        startTime: minutesToTimeString(candidateStart),
        endTime: minutesToTimeString(cursorMin),
        totalDurationMinutes: cursorMin - candidateStart,
        lineItems: linePlans,
      });
    }

    const estimatedTotalAmount = resolvedItems.reduce((sum, item) => {
      const addonsSum = item.addons.reduce(
        (aSum, a) => aSum + a.unitPriceNumber * a.quantity,
        0,
      );
      return sum + item.effectivePriceNumber + addonsSum;
    }, 0);

    const sampleDuration = resolvedItems.reduce(
      (sum, item) =>
        sum +
        (item.staffPool[0]?.effectiveServiceDurationMinutes ?? 0) +
        item.addonExtensionMinutes,
      0,
    );

    return {
      branchId: dto.branchId,
      branchName: ctx.branch.name,
      date: ctx.dateStr,
      timezone: ctx.timezone,
      currencyCode: ctx.currencyCode,
      onlineBookingPaused: false,
      isBookable: slots.length > 0,
      message:
        slots.length === 0
          ? 'No bookable slots remain for the selected combination on this date.'
          : null,
      totalDurationMinutes: sampleDuration,
      estimatedTotalAmount: Number(estimatedTotalAmount.toFixed(2)),
      serviceBreakdown: resolvedItems.map((item) => ({
        serviceId: item.serviceId,
        serviceName: item.serviceName,
        priceAmount: item.effectivePriceNumber,
        addonExtensionMinutes: item.addonExtensionMinutes,
        addons: item.addons.map((a) => ({
          addonId: a.addonId,
          name: a.addonName,
          addonType: a.addonTypeSnapshot,
          quantity: a.quantity,
          unitPrice: a.unitPriceNumber,
          durationMinutes: a.durationMinutesSnapshot,
        })),
      })),
      slots,
    };
  }

  /**
   * Authoritative transactional booking plan validator and resource allocator.
   * Executes inside `prisma.$transaction` with `pg_advisory_xact_lock` protection.
   * Never trusts frontend prices, durations, or availability claims.
   */
  async validateAndResolveBookingPlanInTx(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      branchId: string;
      customerId: string;
      appointmentDateStr: string;
      startTimeStr: string;
      channel: 'staff_desk' | 'online_portal';
      services: BookingPlanServiceInput[];
      excludeAppointmentId?: string;
      allowAlternativeSuggestionOnConflict?: boolean;
    },
  ): Promise<ValidatedBookingPlan> {
    const cleanDate = assertValidDateString(params.appointmentDateStr, 'appointmentDate');
    const cleanStart = assertValidTimeString(params.startTimeStr, 'startTime');

    // 1. Validate customer ownership & blocked status (Module 15)
    const customer = await tx.sms_customers.findFirst({
      where: {
        id: params.customerId,
        organizationId: params.organizationId,
        deletedAt: null,
        mergesAsMerged: { is: null },
      },
      select: { id: true, fullName: true, status: true },
    });

    if (!customer) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer profile not found in this organization.',
      });
    }

    if (customer.status === sms_customers_status.blocked) {
      throw new BadRequestException({
        code: 'CUSTOMER_BLOCKED',
        message: `Customer "${customer.fullName}" is currently blocked and cannot book new appointments.`,
      });
    }

    // 2. Consistent advisory lock ordering: branch/date lock, then sorted staff locks
    const branchDateLockKey = `appt_branch:${params.organizationId}:${params.branchId}:${cleanDate}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${branchDateLockKey}))`;

    const uniqueStaffIds = Array.from(
      new Set(params.services.map((s) => s.staffId).filter((id): id is string => Boolean(id))),
    ).sort();
    for (const stId of uniqueStaffIds) {
      const staffLockKey = `appt_staff:${params.organizationId}:${stId}:${cleanDate}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${staffLockKey}))`;
    }

    // 3. Branch schedule, holidays, overrides & booking policy
    const ctx = await this.getBranchScheduleAndPolicy(
      tx,
      params.organizationId,
      params.branchId,
      cleanDate,
    );

    if (params.channel === 'online_portal' && !ctx.branchSettings.onlineBookingEnabled) {
      const contactPhone = ctx.branch.branchContact?.phoneNumber
        ? `${ctx.branch.branchContact.phoneCountryCode || ''} ${ctx.branch.branchContact.phoneNumber}`.trim()
        : null;
      throw new BadRequestException({
        code: 'ONLINE_BOOKING_PAUSED',
        message: contactPhone
          ? `Online booking is paused for ${ctx.branch.name}. Please call ${contactPhone} to book.`
          : `Online booking is paused for ${ctx.branch.name}. Please contact the branch directly.`,
      });
    }

    if (!ctx.isOpen) {
      throw new BadRequestException({
        code: 'BRANCH_CLOSED',
        message: ctx.closedReason || 'Branch is closed on the selected date.',
      });
    }

    const now = new Date();
    const todayLocalStr = getLocalTodayDateStr(ctx.timezone, now);
    if (cleanDate < todayLocalStr) {
      throw new BadRequestException({
        code: 'PAST_APPOINTMENT_DATE',
        message: 'Appointments cannot be booked in the past.',
      });
    }

    const firstStartUtc = localDateTimeToUtc(cleanDate, cleanStart, ctx.timezone);
    const leadMs =
      (params.channel === 'online_portal' ? ctx.branchSettings.minBookingLeadMinutes : 0) * 60000;
    if (firstStartUtc.getTime() < now.getTime() + leadMs) {
      throw new BadRequestException({
        code: 'BOOKING_LEAD_TIME_NOT_MET',
        message:
          params.channel === 'online_portal' && ctx.branchSettings.minBookingLeadMinutes > 0
            ? `Online bookings require at least ${ctx.branchSettings.minBookingLeadMinutes} minutes advance notice.`
            : 'Selected appointment time has already passed.',
      });
    }

    const daysDiff = Math.round(
      (parseDateOnlyUtc(cleanDate).getTime() - parseDateOnlyUtc(todayLocalStr).getTime()) /
        86400000,
    );
    if (
      params.channel === 'online_portal' &&
      daysDiff > ctx.branchSettings.maxBookingAdvanceDays
    ) {
      throw new BadRequestException({
        code: 'MAX_ADVANCE_BOOKING_EXCEEDED',
        message: `Appointments can only be booked up to ${ctx.branchSettings.maxBookingAdvanceDays} days in advance.`,
      });
    }

    // Sort requested services by sequenceOrder preserving array order
    const orderedInputs = params.services
      .map((s, idx) => ({
        ...s,
        resolvedOrder: s.sequenceOrder ?? idx + 1,
        originalIndex: idx,
      }))
      .sort((a, b) =>
        a.resolvedOrder !== b.resolvedOrder
          ? a.resolvedOrder - b.resolvedOrder
          : a.originalIndex - b.originalIndex,
      );

    let cursorMin = timeStringToMinutes(cleanStart);
    const linePlans: ValidatedServiceLinePlan[] = [];
    const claimedStaffWindows = new Map<string, Array<{ startMin: number; endMin: number }>>();

    for (let i = 0; i < orderedInputs.length; i++) {
      const input = orderedInputs[i];
      const svcResolved = await this.resolveServiceAndAddons(tx, {
        organizationId: params.organizationId,
        branchId: params.branchId,
        serviceId: input.serviceId,
        targetDate: ctx.targetDate,
        channel: params.channel,
        addons: input.addons,
      });

      const lineStartMin = input.scheduledStartTime
        ? timeStringToMinutes(input.scheduledStartTime)
        : cursorMin;

      if (lineStartMin < cursorMin) {
        throw new BadRequestException({
          code: 'INVALID_SERVICE_SEQUENCE',
          message: `Service "${svcResolved.service.name}" start time overlaps the preceding service in the sequence.`,
        });
      }

      const eligibleStaff = await this.resolveEligibleStaffForService(tx, {
        organizationId: params.organizationId,
        branchId: params.branchId,
        serviceId: input.serviceId,
        serviceName: svcResolved.service.name,
        staffId: input.staffId,
        baseServiceDurationMinutes: svcResolved.baseDurationMinutes,
        targetDate: ctx.targetDate,
      });

      if (eligibleStaff.length === 0) {
        throw new BadRequestException({
          code: 'NO_ELIGIBLE_STAFF',
          message: `No eligible staff member is available to perform "${svcResolved.service.name}" at this branch.`,
        });
      }

      let chosenStaff: {
        staffId: string;
        fullName: string;
        effectiveServiceDurationMinutes: number;
      } | null = null;
      let staffRejectionReasons: string[] = [];

      for (const candidateStaff of eligibleStaff) {
        const dur =
          candidateStaff.effectiveServiceDurationMinutes +
          svcResolved.addonExtensionMinutes;
        const lineEndMin = lineStartMin + dur;

        if (lineStartMin < ctx.openMin || lineEndMin > ctx.closeMin) {
          staffRejectionReasons.push(
            `Booking "${svcResolved.service.name}" (${minutesToTimeString(lineStartMin)}–${minutesToTimeString(lineEndMin)}) extends outside branch operating hours (${minutesToTimeString(ctx.openMin)}–${minutesToTimeString(ctx.closeMin)}).`,
          );
          continue;
        }

        const avail = await this.getStaffFreeIntervalsForDate(tx, {
          organizationId: params.organizationId,
          branchId: params.branchId,
          staffId: candidateStaff.staffId,
          targetDate: ctx.targetDate,
          dateStr: cleanDate,
          dayOfWeek: ctx.dayOfWeek,
          timezone: ctx.timezone,
          branchOpenMin: ctx.openMin,
          branchCloseMin: ctx.closeMin,
          branchBreaks: ctx.breakIntervals,
          excludeAppointmentId: params.excludeAppointmentId,
        });

        if (!avail.isAvailable || !this.intervalContains(avail.freeIntervals, lineStartMin, lineEndMin)) {
          staffRejectionReasons.push(
            ...(avail.reasons.length > 0
              ? avail.reasons
              : [
                  `Staff member "${candidateStaff.fullName}" is already booked or unavailable between ${minutesToTimeString(lineStartMin)} and ${minutesToTimeString(lineEndMin)}.`,
                ]),
          );
          continue;
        }

        const intraClaims = claimedStaffWindows.get(candidateStaff.staffId) || [];
        if (intraClaims.some((c) => lineStartMin < c.endMin && lineEndMin > c.startMin)) {
          staffRejectionReasons.push(
            `Staff member "${candidateStaff.fullName}" has overlapping services within this appointment.`,
          );
          continue;
        }

        chosenStaff = candidateStaff;
        break;
      }

      if (!chosenStaff) {
        const alternatives = params.allowAlternativeSuggestionOnConflict
          ? await this.findAlternativeSuggestions(params.organizationId, {
              branchId: params.branchId,
              date: cleanDate,
              channel: params.channel,
              services: params.services.map((s) => ({
                serviceId: s.serviceId,
                staffId: s.staffId ?? undefined,
                preferredResourceId: s.preferredResourceId ?? undefined,
                addons: s.addons,
              })),
              excludeAppointmentId: params.excludeAppointmentId,
            })
          : null;

        throw new ConflictException({
          code: 'SLOT_ALREADY_TAKEN',
          message:
            staffRejectionReasons[0] ||
            'This slot was just taken or the selected staff member is unavailable. Please choose another available option.',
          alternatives,
        });
      }

      const totalLineDuration =
        chosenStaff.effectiveServiceDurationMinutes + svcResolved.addonExtensionMinutes;
      const lineEndMin = lineStartMin + totalLineDuration;

      if (lineStartMin < ctx.openMin || lineEndMin > ctx.closeMin) {
        throw new BadRequestException({
          code: 'OUTSIDE_BRANCH_OPERATING_HOURS',
          message: `The visit extends past branch closing time (${minutesToTimeString(ctx.closeMin)}).`,
        });
      }

      const lineStartLocal = minutesToTimeString(lineStartMin);
      const lineEndLocal = minutesToTimeString(lineEndMin);
      const lineStartUtc = localDateTimeToUtc(cleanDate, lineStartLocal, ctx.timezone);
      const lineEndUtc = localDateTimeToUtc(cleanDate, lineEndLocal, ctx.timezone);

      const resAlloc = await this.allocateResourcesForWindow(tx, {
        organizationId: params.organizationId,
        branchId: params.branchId,
        serviceName: svcResolved.service.name,
        requiredResources: svcResolved.service.serviceRequiredResources,
        preferredResourceId: input.preferredResourceId,
        startUtc: lineStartUtc,
        endUtc: lineEndUtc,
        startMin: lineStartMin,
        endMin: lineEndMin,
        targetDate: ctx.targetDate,
        dateStr: cleanDate,
        dayOfWeek: ctx.dayOfWeek,
        excludeAppointmentId: params.excludeAppointmentId,
      });

      if (!resAlloc.satisfied) {
        const alternatives = params.allowAlternativeSuggestionOnConflict
          ? await this.findAlternativeSuggestions(params.organizationId, {
              branchId: params.branchId,
              date: cleanDate,
              channel: params.channel,
              services: params.services.map((s) => ({
                serviceId: s.serviceId,
                staffId: s.staffId ?? undefined,
                preferredResourceId: s.preferredResourceId ?? undefined,
                addons: s.addons,
              })),
              excludeAppointmentId: params.excludeAppointmentId,
            })
          : null;

        throw new ConflictException({
          code: 'RESOURCE_UNAVAILABLE',
          message:
            resAlloc.reason ||
            `Required physical resource for "${svcResolved.service.name}" is unavailable at this time.`,
          alternatives,
        });
      }

      const claims = claimedStaffWindows.get(chosenStaff.staffId) || [];
      claims.push({ startMin: lineStartMin, endMin: lineEndMin });
      claimedStaffWindows.set(chosenStaff.staffId, claims);

      linePlans.push({
        sequenceOrder: i + 1,
        serviceId: svcResolved.service.id,
        serviceName: svcResolved.service.name,
        staffId: chosenStaff.staffId,
        staffName: chosenStaff.fullName,
        scheduledStartTime: lineStartUtc,
        scheduledEndTime: lineEndUtc,
        startTimeLocal: lineStartLocal,
        endTimeLocal: lineEndLocal,
        baseServiceDurationMinutes: chosenStaff.effectiveServiceDurationMinutes,
        addonExtensionMinutes: svcResolved.addonExtensionMinutes,
        durationMinutesSnapshot: totalLineDuration,
        priceAmountSnapshot: new Prisma.Decimal(
          svcResolved.effectivePriceNumber.toFixed(2),
        ),
        servicePriceNumber: svcResolved.effectivePriceNumber,
        addons: svcResolved.validatedAddons,
        resources: resAlloc.allocations,
      });

      cursorMin = lineEndMin;
    }

    const overallStartTime = linePlans[0].scheduledStartTime;
    const overallEndTime = linePlans[linePlans.length - 1].scheduledEndTime;

    if (ctx.branchSettings.maxConcurrentAppointments) {
      const overlapCount = await tx.sms_appointments.count({
        where: {
          organizationId: params.organizationId,
          branchId: params.branchId,
          appointmentDate: ctx.targetDate,
          status: { in: ['pending', 'confirmed', 'checked_in', 'in_progress'] },
          startTime: { lt: overallEndTime },
          endTime: { gt: overallStartTime },
          ...(params.excludeAppointmentId
            ? { id: { not: params.excludeAppointmentId } }
            : {}),
        },
      });
      if (overlapCount >= ctx.branchSettings.maxConcurrentAppointments) {
        throw new ConflictException({
          code: 'MAX_CONCURRENT_APPOINTMENTS_REACHED',
          message: `This branch has reached its maximum concurrent appointment limit (${ctx.branchSettings.maxConcurrentAppointments}) for this time slot.`,
        });
      }
    }

    const totalAmountNumber = linePlans.reduce((sum, l) => {
      const addonsTotal = l.addons.reduce(
        (aSum, a) => aSum + a.unitPriceNumber * a.quantity,
        0,
      );
      return sum + l.servicePriceNumber + addonsTotal;
    }, 0);

    const totalDurationMinutes = Math.round(
      (overallEndTime.getTime() - overallStartTime.getTime()) / 60000,
    );

    return {
      organizationId: params.organizationId,
      branchId: params.branchId,
      branchName: ctx.branch.name,
      timezone: ctx.timezone,
      currencyCode: ctx.currencyCode,
      currencyDecimalPlaces: ctx.currencyDecimalPlaces,
      appointmentDate: ctx.targetDate,
      appointmentDateStr: cleanDate,
      overallStartTime,
      overallEndTime,
      overallStartLocal: linePlans[0].startTimeLocal,
      overallEndLocal: linePlans[linePlans.length - 1].endTimeLocal,
      totalDurationMinutes,
      totalAmountNumber: Number(totalAmountNumber.toFixed(2)),
      lines: linePlans,
    };
  }

  /**
   * Computes closest alternative time slots and alternative staff options when a conflict occurs.
   */
  async findAlternativeSuggestions(
    organizationId: string,
    query: {
      branchId: string;
      date: string;
      channel: 'staff_desk' | 'online_portal';
      services: Array<{
        serviceId: string;
        staffId?: string;
        preferredResourceId?: string;
        addons?: Array<{ addonId: string; quantity?: number }>;
      }>;
      excludeAppointmentId?: string;
    },
  ) {
    try {
      const [sameStaffResult, anyStaffResult] = await Promise.all([
        this.findAvailableSlots(organizationId, {
          branchId: query.branchId,
          date: query.date,
          channel: query.channel,
          excludeAppointmentId: query.excludeAppointmentId,
          services: query.services,
        }),
        this.findAvailableSlots(organizationId, {
          branchId: query.branchId,
          date: query.date,
          channel: query.channel,
          excludeAppointmentId: query.excludeAppointmentId,
          services: query.services.map((s) => ({
            serviceId: s.serviceId,
            preferredResourceId: s.preferredResourceId,
            addons: s.addons,
          })),
        }),
      ]);

      return {
        sameStaffNextSlots: sameStaffResult.slots.slice(0, 5),
        anyStaffSlots: anyStaffResult.slots.slice(0, 5),
      };
    } catch {
      return { sameStaffNextSlots: [], anyStaffSlots: [] };
    }
  }
}
