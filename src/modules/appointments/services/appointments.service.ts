import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  sms_appointments_bookingSource,
  sms_appointments_status,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
  sms_organizationSettings_appointmentConfirmationMode,
  sms_resources_status,
} from '@prisma/client';
import {
  CUSTOMER_CRM_INGESTION_SERVICE,
  type ICustomerCrmIngestionService,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { PrismaService } from '../../../database/prisma.service';
import { PackageRedemptionService } from '../../service-packages/services/package-redemption.service';
import { formatDate } from '../../staff-scheduling/utils/time-range.util';
import {
  ReassignResourceBookingDto,
  UpdateAppointmentPoliciesDto,
} from '../dto/appointment-actions.dto';
import {
  AddAppointmentServiceLineDto,
  CreateAppointmentDto,
  UpdateAppointmentNotesDto,
} from '../dto/create-appointment.dto';
import { QueryAppointmentsDto } from '../dto/query-appointments.dto';
import {
  AppointmentAccessHelper,
  AppointmentRoleContext,
} from '../utils/appointment-access.helper';
import {
  getLocalTodayDateStr,
  localDateTimeToUtc,
  parseDateOnlyUtc,
  utcToLocalComponents,
} from '../utils/appointment-timezone.util';
import { AppointmentAvailabilityService } from './appointment-availability.service';
import { AppointmentCodeGeneratorService } from './appointment-code-generator.service';
import { AppointmentNotificationService } from './appointment-notification.service';

export interface CustomerNoShowRiskSummary {
  recentNoShowCount: number;
  windowDays: number;
  threshold: number;
  hasNoShowRisk: boolean;
}

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly availabilityService: AppointmentAvailabilityService,
    private readonly codeGenerator: AppointmentCodeGeneratorService,
    private readonly notificationService: AppointmentNotificationService,
    @Optional()
    @Inject(CUSTOMER_CRM_INGESTION_SERVICE)
    private readonly crmIngestion?: ICustomerCrmIngestionService,
    @Optional()
    private readonly packageRedemptionService?: PackageRedemptionService,
  ) {}

  async runInRetryableTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(fn, {
          maxWait: 5000,
          timeout: 15000,
        });
      } catch (err: unknown) {
        const isRetryable =
          err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034';
        if (isRetryable && attempt < maxAttempts) {
          continue;
        }
        // Catch PostgreSQL exclusion constraint violation (23P01) if concurrent check bypassed
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('exclude_active_staff_double_booking') || msg.includes('23P01')) {
          throw new ConflictException({
            code: 'SLOT_ALREADY_TAKEN',
            message:
              'This slot was just taken by another concurrent booking. Please select another available time.',
          });
        }
        throw err;
      }
    }
    throw new ConflictException({
      code: 'TRANSACTION_CONFLICT',
      message: 'Booking could not be completed due to concurrent updates. Please retry.',
    });
  }

  /**
   * Computes rolling-window no-show risk summary for a customer (Task 18.7).
   */
  async getCustomerNoShowRisk(
    organizationId: string,
    customerId: string,
  ): Promise<CustomerNoShowRiskSummary> {
    const orgSettings = await this.prisma.sms_organizationSettings.findUnique({
      where: { organizationId },
      select: { noShowRiskWindowDays: true, noShowRiskThreshold: true },
    });
    const windowDays = orgSettings?.noShowRiskWindowDays ?? 90;
    const threshold = orgSettings?.noShowRiskThreshold ?? 2;
    const cutoffDate = new Date(Date.now() - windowDays * 86400000);

    const recentNoShowCount = await this.prisma.sms_appointmentCancellations.count({
      where: {
        organizationId,
        isNoShow: true,
        cancelledAt: { gte: cutoffDate },
        appointment: { customerId },
      },
    });

    return {
      recentNoShowCount,
      windowDays,
      threshold,
      hasNoShowRisk: recentNoShowCount >= threshold,
    };
  }

  private serializeAppointment(
    appt: any,
    timezone: string,
    noShowRisk?: CustomerNoShowRiskSummary | null,
  ) {
    const startLocal = utcToLocalComponents(appt.startTime, timezone);
    const endLocal = utcToLocalComponents(appt.endTime, timezone);

    const lines = (appt.appointmentServices || [])
      .slice()
      .sort((a: any, b: any) => a.sequenceOrder - b.sequenceOrder)
      .map((line: any) => {
        const lStart = utcToLocalComponents(line.scheduledStartTime, timezone);
        const lEnd = utcToLocalComponents(line.scheduledEndTime, timezone);
        const addons = (line.appointmentServiceAddons || []).map((a: any) => ({
          id: a.id,
          addonId: a.addonId,
          name: a.addon?.name || 'Add-on',
          addonType: a.addonTypeSnapshot,
          quantity: a.quantity,
          priceAmountSnapshot: Number(a.priceAmountSnapshot),
          durationMinutesSnapshot: a.durationMinutesSnapshot,
          lineTotalAmount: Number((Number(a.priceAmountSnapshot) * a.quantity).toFixed(2)),
        }));
        const addonsTotal = addons.reduce((s: number, a: any) => s + a.lineTotalAmount, 0);
        const servicePrice = Number(line.priceAmountSnapshot);
        return {
          id: line.id,
          serviceId: line.serviceId,
          serviceName: line.service?.name || 'Service',
          staffId: line.staffId,
          staff: line.staff
            ? {
                id: line.staff.id,
                fullName: line.staff.fullName,
                profilePhotoUrl: line.staff.profilePhotoUrl,
              }
            : null,
          scheduledStartTime: line.scheduledStartTime,
          scheduledEndTime: line.scheduledEndTime,
          startTimeLocal: lStart.timeStr,
          endTimeLocal: lEnd.timeStr,
          durationMinutesSnapshot: line.durationMinutesSnapshot,
          priceAmountSnapshot: servicePrice,
          addonsTotalAmount: Number(addonsTotal.toFixed(2)),
          lineTotalAmount: Number((servicePrice + addonsTotal).toFixed(2)),
          sequenceOrder: line.sequenceOrder,
          status: line.status,
          packageUsageLogId: line.packageUsageLogId || null,
          addons,
          resourceBookings: (line.resourceBookings || []).map((rb: any) => ({
            id: rb.id,
            resourceId: rb.resourceId,
            resourceLabel: rb.resource?.label || 'Resource',
            resourceStatus: rb.resource?.status || null,
            resourceType: rb.resource?.resourceType || null,
            startTime: rb.startTime,
            endTime: rb.endTime,
            isActiveBooking: rb.isActiveBooking,
            isReleased: rb.isReleased,
            needsReassignment: rb.needsReassignment,
          })),
        };
      });

    const totalAmount = lines.reduce((sum: number, l: any) => sum + l.lineTotalAmount, 0);
    const totalDurationMinutes = Math.max(
      0,
      Math.round(
        (new Date(appt.endTime).getTime() - new Date(appt.startTime).getTime()) / 60000,
      ),
    );

    return {
      id: appt.id,
      appointmentCode: appt.appointmentCode,
      organizationId: appt.organizationId,
      branchId: appt.branchId,
      branch: appt.branch || null,
      customerId: appt.customerId,
      customer: appt.customer || null,
      appointmentDate: formatDate(appt.appointmentDate),
      startTime: appt.startTime,
      endTime: appt.endTime,
      startTimeLocal: startLocal.timeStr,
      endTimeLocal: endLocal.timeStr,
      timezone,
      totalDurationMinutes,
      totalAmount: Number(totalAmount.toFixed(2)),
      bookingSource: appt.bookingSource,
      notes: appt.notes ?? null,
      status: appt.status,
      checkedInAt: appt.checkedInAt ?? null,
      isEarlyCheckIn: Boolean(appt.isEarlyCheckIn),
      confirmedAt: appt.confirmedAt ?? null,
      needsResourceReassignment: Boolean(appt.needsResourceReassignment),
      outstandingFeeAmount:
        appt.outstandingFeeAmount !== null && appt.outstandingFeeAmount !== undefined
          ? Number(appt.outstandingFeeAmount)
          : null,
      createdById: appt.createdById ?? null,
      createdBy: appt.createdBy || null,
      createdAt: appt.createdAt,
      updatedAt: appt.updatedAt,
      services: lines,
      statusLogs: appt.statusLogs || undefined,
      rescheduleLogs: appt.rescheduleLogs
        ? appt.rescheduleLogs.map((r: any) => ({
            ...r,
            previousDate: formatDate(r.previousDate),
            newDate: formatDate(r.newDate),
            previousStartLocal: utcToLocalComponents(r.previousStartTime, timezone).timeStr,
            previousEndLocal: utcToLocalComponents(r.previousEndTime, timezone).timeStr,
            newStartLocal: utcToLocalComponents(r.newStartTime, timezone).timeStr,
            newEndLocal: utcToLocalComponents(r.newEndTime, timezone).timeStr,
          }))
        : undefined,
      cancellation: appt.cancellation
        ? {
            ...appt.cancellation,
            cancellationFeeAmount:
              appt.cancellation.cancellationFeeAmount !== null &&
              appt.cancellation.cancellationFeeAmount !== undefined
                ? Number(appt.cancellation.cancellationFeeAmount)
                : null,
          }
        : null,
      noShowRisk: noShowRisk ?? undefined,
    };
  }

  private getDetailSelect() {
    return {
      id: true,
      appointmentCode: true,
      organizationId: true,
      branchId: true,
      customerId: true,
      appointmentDate: true,
      startTime: true,
      endTime: true,
      bookingSource: true,
      notes: true,
      status: true,
      checkedInAt: true,
      isEarlyCheckIn: true,
      confirmedAt: true,
      needsResourceReassignment: true,
      outstandingFeeAmount: true,
      createdById: true,
      createdAt: true,
      updatedAt: true,
      branch: {
        select: {
          id: true,
          name: true,
          code: true,
          branchContact: { select: { phoneCountryCode: true, phoneNumber: true, email: true } },
        },
      },
      customer: {
        select: {
          id: true,
          customerCode: true,
          fullName: true,
          phoneCountryCode: true,
          phoneNumber: true,
          email: true,
          status: true,
        },
      },
      createdBy: {
        select: { id: true, displayName: true, email: true },
      },
      appointmentServices: {
        orderBy: { sequenceOrder: 'asc' as const },
        select: {
          id: true,
          serviceId: true,
          staffId: true,
          scheduledStartTime: true,
          scheduledEndTime: true,
          durationMinutesSnapshot: true,
          priceAmountSnapshot: true,
          sequenceOrder: true,
          status: true,
          packageUsageLogId: true,
          service: { select: { id: true, name: true, slug: true } },
          staff: { select: { id: true, fullName: true, profilePhotoUrl: true } },
          appointmentServiceAddons: {
            select: {
              id: true,
              addonId: true,
              addonTypeSnapshot: true,
              quantity: true,
              priceAmountSnapshot: true,
              durationMinutesSnapshot: true,
              addon: { select: { id: true, name: true } },
            },
          },
          resourceBookings: {
            select: {
              id: true,
              resourceId: true,
              startTime: true,
              endTime: true,
              isActiveBooking: true,
              isReleased: true,
              needsReassignment: true,
              resource: {
                select: {
                  id: true,
                  label: true,
                  status: true,
                  resourceType: { select: { id: true, name: true, category: true } },
                },
              },
            },
          },
        },
      },
      statusLogs: {
        orderBy: { changedAt: 'asc' as const },
        select: {
          id: true,
          fromStatus: true,
          toStatus: true,
          changedById: true,
          note: true,
          changedAt: true,
          changedBy: { select: { id: true, displayName: true } },
        },
      },
      rescheduleLogs: {
        orderBy: { rescheduledAt: 'desc' as const },
        select: {
          id: true,
          previousDate: true,
          previousStartTime: true,
          previousEndTime: true,
          newDate: true,
          newStartTime: true,
          newEndTime: true,
          rescheduledById: true,
          cutoffOverridden: true,
          reason: true,
          rescheduledAt: true,
          rescheduledBy: { select: { id: true, displayName: true } },
        },
      },
      cancellation: {
        select: {
          id: true,
          cancelledById: true,
          cancellationReason: true,
          cancellationNotes: true,
          isNoShow: true,
          cancellationFeeAmount: true,
          feeOutstanding: true,
          feeWaived: true,
          feeWaivedById: true,
          feeWaiveReason: true,
          cancelledAt: true,
          cancelledBy: { select: { id: true, displayName: true } },
          feeWaivedBy: { select: { id: true, displayName: true } },
        },
      },
    };
  }

  /**
   * Task 18.1–18.4: Creates a complete appointment atomically using the centralized availability engine.
   */
  async createAppointment(
    ctx: AppointmentRoleContext,
    dto: CreateAppointmentDto,
    options?: {
      channel?: 'staff_desk' | 'online_portal';
      ipAddress?: string;
    },
  ) {
    const channel = options?.channel ?? (ctx.isCustomer ? 'online_portal' : 'staff_desk');
    const isPortal = channel === 'online_portal';

    // Derive authoritative customerId and createdById from authenticated user for Customer Portal
    const resolvedCustomerId = isPortal && ctx.isCustomer ? ctx.customerId : dto.customerId;
    if (!resolvedCustomerId) {
      throw new BadRequestException({
        code: 'CUSTOMER_REQUIRED',
        message: isPortal
          ? 'Your user account is not linked to an active customer profile in this organization.'
          : 'customerId is required to book an appointment.',
      });
    }

    if (!isPortal) {
      AppointmentAccessHelper.assertBranchAccess(ctx, dto.branchId);
    }

    const bookingSource: sms_appointments_bookingSource = isPortal
      ? sms_appointments_bookingSource.online_portal
      : dto.bookingSource ?? sms_appointments_bookingSource.staff_booked;

    const createdById = isPortal && ctx.isCustomer ? null : ctx.userId;

    const result = await this.runInRetryableTransaction(async (tx) => {
      const plan = await this.availabilityService.validateAndResolveBookingPlanInTx(
        tx,
        {
          organizationId: ctx.organizationId,
          branchId: dto.branchId,
          customerId: resolvedCustomerId,
          appointmentDateStr: dto.appointmentDate,
          startTimeStr: dto.startTime,
          channel,
          services: dto.services,
          allowAlternativeSuggestionOnConflict: true,
        },
      );

      const orgSettings = await tx.sms_organizationSettings.findUnique({
        where: { organizationId: ctx.organizationId },
        select: { appointmentConfirmationMode: true },
      });
      const autoConfirm =
        (orgSettings?.appointmentConfirmationMode ??
          sms_organizationSettings_appointmentConfirmationMode.auto) ===
        sms_organizationSettings_appointmentConfirmationMode.auto;

      const year = Number(plan.appointmentDateStr.slice(0, 4));
      const appointmentCode = await this.codeGenerator.generateNextCode(
        tx,
        ctx.organizationId,
        year,
      );

      const now = new Date();
      const initialStatus = autoConfirm
        ? sms_appointments_status.confirmed
        : sms_appointments_status.pending;

      const appointment = await tx.sms_appointments.create({
        data: {
          appointmentCode,
          organizationId: ctx.organizationId,
          branchId: dto.branchId,
          customerId: resolvedCustomerId,
          appointmentDate: plan.appointmentDate,
          startTime: plan.overallStartTime,
          endTime: plan.overallEndTime,
          bookingSource,
          notes: dto.notes?.trim() || null,
          status: initialStatus,
          confirmedAt: autoConfirm ? now : null,
          createdById,
        },
        select: { id: true, appointmentCode: true, status: true },
      });

      // Persist line items, add-ons, and resource bookings
      for (let i = 0; i < plan.lines.length; i++) {
        const line = plan.lines[i];
        const inputLine = dto.services[i];

        const lineRecord = await tx.sms_appointmentServices.create({
          data: {
            organizationId: ctx.organizationId,
            appointmentId: appointment.id,
            serviceId: line.serviceId,
            staffId: line.staffId,
            scheduledStartTime: line.scheduledStartTime,
            scheduledEndTime: line.scheduledEndTime,
            durationMinutesSnapshot: line.durationMinutesSnapshot,
            priceAmountSnapshot: line.priceAmountSnapshot,
            sequenceOrder: line.sequenceOrder,
            status: 'scheduled',
            isActiveBooking: true,
            packageUsageLogId: inputLine?.packageUsageLogId || null,
          },
          select: { id: true },
        });

        if (line.addons.length > 0) {
          await tx.sms_appointmentServiceAddons.createMany({
            data: line.addons.map((a) => ({
              organizationId: ctx.organizationId,
              appointmentServiceId: lineRecord.id,
              addonId: a.addonId,
              addonTypeSnapshot: a.addonTypeSnapshot,
              quantity: a.quantity,
              priceAmountSnapshot: a.priceAmountSnapshot,
              durationMinutesSnapshot: a.durationMinutesSnapshot,
            })),
          });
        }

        if (line.resources.length > 0) {
          await tx.sms_appointmentResourceBookings.createMany({
            data: line.resources.map((r) => ({
              organizationId: ctx.organizationId,
              branchId: dto.branchId,
              appointmentServiceId: lineRecord.id,
              resourceId: r.resourceId,
              startTime: line.scheduledStartTime,
              endTime: line.scheduledEndTime,
              isActiveBooking: true,
              isReleased: false,
              needsReassignment: false,
            })),
          });
        }
      }

      // Immutable status logs (Task 18.5)
      await tx.sms_appointmentStatusLogs.create({
        data: {
          organizationId: ctx.organizationId,
          appointmentId: appointment.id,
          fromStatus: null,
          toStatus: sms_appointments_status.pending,
          changedById: createdById,
          note:
            bookingSource === sms_appointments_bookingSource.online_portal
              ? 'Booked via online customer portal'
              : `Booked via ${bookingSource.replace('_', ' ')}`,
          changedAt: now,
        },
      });

      if (autoConfirm) {
        await tx.sms_appointmentStatusLogs.create({
          data: {
            organizationId: ctx.organizationId,
            appointmentId: appointment.id,
            fromStatus: sms_appointments_status.pending,
            toStatus: sms_appointments_status.confirmed,
            changedById: null, // System-triggered auto-confirmation
            note: 'Automatically confirmed per organization policy',
            changedAt: new Date(now.getTime() + 1),
          },
        });
      }

      // Module 16 CRM Timeline Ingestion (idempotent)
      if (this.crmIngestion) {
        await this.crmIngestion.recordEventInTx(tx, {
          organizationId: ctx.organizationId,
          customerId: resolvedCustomerId,
          branchId: dto.branchId,
          eventType: sms_customerTimelineEvents_eventType.appointment_booked,
          eventCategory: sms_customerTimelineEvents_category.bookings,
          sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
          isPortalEligible: true,
          eventSourceModule: 'appointments',
          sourceRecordId: appointment.id,
          idempotencyKey: `appt:booked:${appointment.id}`,
          eventSummary: `Appointment ${appointmentCode} booked (${plan.lines.map((l) => l.serviceName).join(', ')})`,
          eventAmount: plan.totalAmountNumber,
          currencyCode: plan.currencyCode,
          currencyDecimalPlaces: plan.currencyDecimalPlaces,
          metadata: {
            appointmentCode,
            bookingSource,
            status: initialStatus,
            serviceCount: plan.lines.length,
          },
          occurredAt: now,
          actorUserId: createdById,
        });
      }

      await AppointmentAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        createdById,
        'APPOINTMENT_CREATED',
        null,
        {
          appointmentId: appointment.id,
          appointmentCode,
          branchId: dto.branchId,
          customerId: resolvedCustomerId,
          bookingSource,
          status: initialStatus,
          totalAmount: plan.totalAmountNumber,
        },
        options?.ipAddress,
      );

      const full = await tx.sms_appointments.findUnique({
        where: { id: appointment.id },
        select: this.getDetailSelect(),
      });

      return { full, plan, autoConfirm };
    });

    const risk = await this.getCustomerNoShowRisk(
      ctx.organizationId,
      resolvedCustomerId,
    );
    const serialized = this.serializeAppointment(
      result.full,
      result.plan.timezone,
      risk,
    );

    await this.notificationService.dispatch({
      organizationId: ctx.organizationId,
      branchId: dto.branchId,
      appointmentId: serialized.id,
      appointmentCode: serialized.appointmentCode,
      eventType: result.autoConfirm ? 'APPOINTMENT_CONFIRMED' : 'APPOINTMENT_BOOKED',
      recipientEmail: serialized.customer?.email,
      recipientName: serialized.customer?.fullName,
      subject: result.autoConfirm
        ? `Appointment Confirmed — ${serialized.appointmentCode}`
        : `Appointment Received (Pending Confirmation) — ${serialized.appointmentCode}`,
      message: `Your appointment ${serialized.appointmentCode} at ${result.plan.branchName} is scheduled for ${serialized.appointmentDate} at ${serialized.startTimeLocal}.`,
    });

    return serialized;
  }

  /**
   * Lists appointments with server-side pagination, RBAC isolation, and multi-filters.
   */
  async listAppointments(ctx: AppointmentRoleContext, query: QueryAppointmentsDto) {
    if (query.branchId && !ctx.isCustomer) {
      AppointmentAccessHelper.assertBranchAccess(ctx, query.branchId);
    }

    const page = Math.max(1, Number(query.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 15)));
    const skip = (page - 1) * limit;

    const where: Prisma.sms_appointmentsWhereInput = {
      organizationId: ctx.organizationId,
    };

    // Role-level isolation
    if (AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      if (!ctx.customerId) {
        return createPaginatedResponse([], 0, page, limit);
      }
      where.customerId = ctx.customerId;
    } else if (AppointmentAccessHelper.isStrictServiceStaffOnly(ctx)) {
      if (!ctx.staffId) {
        return createPaginatedResponse([], 0, page, limit);
      }
      where.appointmentServices = {
        some: { staffId: ctx.staffId },
      };
    }

    if (query.branchId) {
      where.branchId = query.branchId;
    } else if (!ctx.isAllBranches && !ctx.isCustomer) {
      where.branchId = { in: ctx.allowedBranchIds };
    }

    if (query.customerId && !AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      where.customerId = query.customerId;
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.bookingSource) {
      where.bookingSource = query.bookingSource;
    }

    if (query.needsResourceReassignment !== undefined) {
      where.needsResourceReassignment = query.needsResourceReassignment;
    }

    if (query.staffId && !AppointmentAccessHelper.isStrictServiceStaffOnly(ctx)) {
      where.appointmentServices = {
        some: { staffId: query.staffId },
      };
    }

    if (query.serviceId) {
      where.appointmentServices = {
        ...(where.appointmentServices || {}),
        some: {
          ...((where.appointmentServices as any)?.some || {}),
          serviceId: query.serviceId,
        },
      };
    }

    const todayStr = getLocalTodayDateStr(ctx.timezone);
    const todayDate = parseDateOnlyUtc(todayStr);

    if (query.date) {
      where.appointmentDate = parseDateOnlyUtc(query.date);
    } else if (query.view === 'today') {
      where.appointmentDate = todayDate;
    } else if (query.view === 'upcoming') {
      where.appointmentDate = { gte: todayDate };
      if (!query.status) {
        where.status = {
          in: ['pending', 'confirmed', 'checked_in', 'in_progress'],
        };
      }
    } else if (query.fromDate || query.toDate) {
      where.appointmentDate = {
        ...(query.fromDate ? { gte: parseDateOnlyUtc(query.fromDate) } : {}),
        ...(query.toDate ? { lte: parseDateOnlyUtc(query.toDate) } : {}),
      };
    }

    const s = query.search?.trim();
    if (s) {
      where.OR = [
        { appointmentCode: { contains: s, mode: 'insensitive' } },
        { customer: { fullName: { contains: s, mode: 'insensitive' } } },
        { customer: { phoneNumber: { contains: s, mode: 'insensitive' } } },
        { customer: { email: { contains: s, mode: 'insensitive' } } },
        {
          appointmentServices: {
            some: { service: { name: { contains: s, mode: 'insensitive' } } },
          },
        },
      ];
    }

    const sortDir: Prisma.SortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';
    const orderBy: Prisma.sms_appointmentsOrderByWithRelationInput[] =
      query.sortBy === 'createdAt'
        ? [{ createdAt: sortDir }]
        : query.sortBy === 'appointmentDate'
        ? [{ appointmentDate: sortDir }, { startTime: sortDir }]
        : [{ startTime: sortDir }, { createdAt: sortDir }];

    const [total, rows] = await Promise.all([
      this.prisma.sms_appointments.count({ where }),
      this.prisma.sms_appointments.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: {
          id: true,
          appointmentCode: true,
          organizationId: true,
          branchId: true,
          customerId: true,
          appointmentDate: true,
          startTime: true,
          endTime: true,
          bookingSource: true,
          notes: true,
          status: true,
          checkedInAt: true,
          isEarlyCheckIn: true,
          confirmedAt: true,
          needsResourceReassignment: true,
          outstandingFeeAmount: true,
          createdById: true,
          createdAt: true,
          updatedAt: true,
          branch: { select: { id: true, name: true, code: true } },
          customer: {
            select: {
              id: true,
              customerCode: true,
              fullName: true,
              phoneCountryCode: true,
              phoneNumber: true,
              email: true,
              status: true,
            },
          },
          appointmentServices: {
            orderBy: { sequenceOrder: 'asc' },
            select: {
              id: true,
              serviceId: true,
              staffId: true,
              scheduledStartTime: true,
              scheduledEndTime: true,
              durationMinutesSnapshot: true,
              priceAmountSnapshot: true,
              sequenceOrder: true,
              status: true,
              service: { select: { id: true, name: true } },
              staff: { select: { id: true, fullName: true, profilePhotoUrl: true } },
              appointmentServiceAddons: {
                select: {
                  id: true,
                  addonId: true,
                  addonTypeSnapshot: true,
                  quantity: true,
                  priceAmountSnapshot: true,
                  durationMinutesSnapshot: true,
                  addon: { select: { id: true, name: true } },
                },
              },
              resourceBookings: {
                select: {
                  id: true,
                  resourceId: true,
                  startTime: true,
                  endTime: true,
                  isActiveBooking: true,
                  isReleased: true,
                  needsReassignment: true,
                  resource: {
                    select: {
                      id: true,
                      label: true,
                      status: true,
                      resourceType: { select: { id: true, name: true } },
                    },
                  },
                },
              },
            },
          },
          cancellation: {
            select: {
              id: true,
              cancellationReason: true,
              isNoShow: true,
              cancellationFeeAmount: true,
              feeOutstanding: true,
              feeWaived: true,
              cancelledAt: true,
            },
          },
        },
      }),
    ]);

    const items = rows.map((r) => this.serializeAppointment(r, ctx.timezone));
    return createPaginatedResponse(items, total, page, limit);
  }

  /**
   * Summary KPIs and operational tab counts scoped to user's access boundaries.
   */
  async getSummary(ctx: AppointmentRoleContext, branchId?: string) {
    if (branchId && !ctx.isCustomer) {
      AppointmentAccessHelper.assertBranchAccess(ctx, branchId);
    }

    const baseWhere: Prisma.sms_appointmentsWhereInput = {
      organizationId: ctx.organizationId,
    };
    if (AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      if (!ctx.customerId) {
        return {
          total: 0,
          today: 0,
          upcoming: 0,
          pending: 0,
          confirmed: 0,
          checked_in: 0,
          in_progress: 0,
          completed: 0,
          cancelled: 0,
          no_show: 0,
          needsResourceReassignment: 0,
        };
      }
      baseWhere.customerId = ctx.customerId;
    } else if (AppointmentAccessHelper.isStrictServiceStaffOnly(ctx)) {
      if (!ctx.staffId) {
        return {
          total: 0,
          today: 0,
          upcoming: 0,
          pending: 0,
          confirmed: 0,
          checked_in: 0,
          in_progress: 0,
          completed: 0,
          cancelled: 0,
          no_show: 0,
          needsResourceReassignment: 0,
        };
      }
      baseWhere.appointmentServices = { some: { staffId: ctx.staffId } };
    }

    if (branchId) {
      baseWhere.branchId = branchId;
    } else if (!ctx.isAllBranches && !ctx.isCustomer) {
      baseWhere.branchId = { in: ctx.allowedBranchIds };
    }

    const todayDate = parseDateOnlyUtc(getLocalTodayDateStr(ctx.timezone));

    const [grouped, todayCount, upcomingCount, reassignmentCount] = await Promise.all([
      this.prisma.sms_appointments.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { id: true },
      }),
      this.prisma.sms_appointments.count({
        where: { ...baseWhere, appointmentDate: todayDate },
      }),
      this.prisma.sms_appointments.count({
        where: {
          ...baseWhere,
          appointmentDate: { gte: todayDate },
          status: { in: ['pending', 'confirmed', 'checked_in', 'in_progress'] },
        },
      }),
      this.prisma.sms_appointments.count({
        where: {
          ...baseWhere,
          needsResourceReassignment: true,
          status: { in: ['pending', 'confirmed', 'checked_in', 'in_progress'] },
        },
      }),
    ]);

    const counts: Record<string, number> = {
      pending: 0,
      confirmed: 0,
      checked_in: 0,
      in_progress: 0,
      completed: 0,
      cancelled: 0,
      no_show: 0,
    };
    let total = 0;
    for (const g of grouped) {
      counts[g.status] = g._count.id;
      total += g._count.id;
    }

    return {
      total,
      today: todayCount,
      upcoming: upcomingCount,
      pending: counts.pending,
      confirmed: counts.confirmed,
      checked_in: counts.checked_in,
      in_progress: counts.in_progress,
      completed: counts.completed,
      cancelled: counts.cancelled,
      no_show: counts.no_show,
      needsResourceReassignment: reassignmentCount,
    };
  }

  /**
   * Retrieves full appointment details with authorization & ownership checks.
   */
  async getAppointmentById(ctx: AppointmentRoleContext, appointmentId: string) {
    const appt = await this.prisma.sms_appointments.findFirst({
      where: { id: appointmentId, organizationId: ctx.organizationId },
      select: this.getDetailSelect(),
    });

    if (!appt) {
      throw new NotFoundException({
        code: 'APPOINTMENT_NOT_FOUND',
        message: 'Appointment not found in this organization.',
      });
    }

    if (AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      if (!ctx.customerId || appt.customerId !== ctx.customerId) {
        throw new ForbiddenException({
          code: 'APPOINTMENT_ACCESS_DENIED',
          message: 'You may only view your own appointments.',
        });
      }
    } else if (AppointmentAccessHelper.isStrictServiceStaffOnly(ctx)) {
      const isAssigned = appt.appointmentServices.some(
        (line) => line.staffId === ctx.staffId,
      );
      if (!isAssigned) {
        throw new ForbiddenException({
          code: 'APPOINTMENT_ACCESS_DENIED',
          message: 'You may only view appointments assigned to you.',
        });
      }
    } else {
      AppointmentAccessHelper.assertBranchAccess(ctx, appt.branchId);
    }

    const risk = await this.getCustomerNoShowRisk(ctx.organizationId, appt.customerId);
    const serialized = this.serializeAppointment(appt, ctx.timezone, risk);

    // Surface Module 12 eligible package indicators when available (read-only)
    let eligiblePackagesByService: Record<string, unknown[]> = {};
    if (this.packageRedemptionService && !AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      try {
        const uniqueServiceIds = Array.from(
          new Set(appt.appointmentServices.map((s) => s.serviceId)),
        );
        const pkgChecks = await Promise.all(
          uniqueServiceIds.map(async (serviceId) => {
            const res = await this.packageRedemptionService!.getEligiblePackagesForService(
              ctx.organizationId,
              appt.customerId,
              serviceId,
              appt.branchId,
            );
            return [serviceId, res?.eligiblePackages || []] as const;
          }),
        );
        eligiblePackagesByService = Object.fromEntries(pkgChecks);
      } catch {
        eligiblePackagesByService = {};
      }
    }

    return {
      ...serialized,
      eligiblePackagesByService,
    };
  }

  /**
   * Customer search for booking wizard with blocked flag & rolling no-show risk indicator.
   * Defaults to latest 5 active customers; search uses pg_trgm / btree_gin indexes & bounded take.
   */
  async searchBookingCustomers(
    ctx: AppointmentRoleContext,
    search?: string,
    limit?: number,
  ) {
    const q = search?.trim() || '';
    const take = q
      ? Math.min(Math.max(Number(limit) || 15, 1), 25)
      : Math.min(Math.max(Number(limit) || 5, 1), 25);

    let searchFilter: Prisma.sms_customersWhereInput | undefined;
    if (q) {
      const digitsOnly = q.replace(/\D/g, '');
      const isPhoneLike = /^[\d+\-\s()]+$/.test(q) && digitsOnly.length > 0;
      const isEmailLike = q.includes('@');
      const usePrefixOnly = q.length < 3;

      if (isPhoneLike) {
        const phoneOp = usePrefixOnly
          ? { startsWith: digitsOnly, mode: 'insensitive' as const }
          : { contains: digitsOnly, mode: 'insensitive' as const };
        const rawPhoneOp = usePrefixOnly
          ? { startsWith: q, mode: 'insensitive' as const }
          : { contains: q, mode: 'insensitive' as const };
        searchFilter = {
          OR: [
            { phoneNormalized: phoneOp },
            { phoneNumber: rawPhoneOp },
            { customerCode: rawPhoneOp },
          ],
        };
      } else if (isEmailLike) {
        searchFilter = {
          email: usePrefixOnly
            ? { startsWith: q, mode: 'insensitive' }
            : { contains: q, mode: 'insensitive' },
        };
      } else if (usePrefixOnly) {
        searchFilter = {
          OR: [
            { fullName: { startsWith: q, mode: 'insensitive' } },
            { customerCode: { startsWith: q, mode: 'insensitive' } },
            { phoneNumber: { startsWith: q, mode: 'insensitive' } },
            { email: { startsWith: q, mode: 'insensitive' } },
          ],
        };
      } else {
        searchFilter = {
          OR: [
            { fullName: { contains: q, mode: 'insensitive' } },
            { phoneNumber: { contains: q, mode: 'insensitive' } },
            { phoneNormalized: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
            { customerCode: { contains: q, mode: 'insensitive' } },
          ],
        };
      }
    }

    const [customers, orgSettings] = await Promise.all([
      this.prisma.sms_customers.findMany({
        where: {
          organizationId: ctx.organizationId,
          deletedAt: null,
          mergesAsMerged: { is: null },
          ...(searchFilter ? searchFilter : {}),
        },
        take,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          customerCode: true,
          fullName: true,
          phoneCountryCode: true,
          phoneNumber: true,
          email: true,
          status: true,
        },
      }),
      this.prisma.sms_organizationSettings.findUnique({
        where: { organizationId: ctx.organizationId },
        select: { noShowRiskWindowDays: true, noShowRiskThreshold: true },
      }),
    ]);

    if (customers.length === 0) return [];

    const windowDays = orgSettings?.noShowRiskWindowDays ?? 90;
    const threshold = orgSettings?.noShowRiskThreshold ?? 2;
    const cutoffDate = new Date(Date.now() - windowDays * 86400000);

    const customerIds = customers.map((c) => c.id);
    const noShowRows = await this.prisma.sms_appointmentCancellations.findMany({
      where: {
        organizationId: ctx.organizationId,
        isNoShow: true,
        cancelledAt: { gte: cutoffDate },
        appointment: { customerId: { in: customerIds } },
      },
      select: {
        appointment: { select: { customerId: true } },
      },
    });

    const noShowCountMap = new Map<string, number>();
    for (const r of noShowRows) {
      const cid = r.appointment.customerId;
      noShowCountMap.set(cid, (noShowCountMap.get(cid) || 0) + 1);
    }

    return customers.map((c) => {
      const recentNoShowCount = noShowCountMap.get(c.id) || 0;
      return {
        ...c,
        isBlocked: c.status === 'blocked',
        noShowRisk: {
          recentNoShowCount,
          windowDays,
          threshold,
          hasNoShowRisk: recentNoShowCount >= threshold,
        },
      };
    });
  }

  /**
   * Updates only permitted non-lifecycle metadata (notes).
   */
  async updateAppointmentNotes(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    dto: UpdateAppointmentNotesDto,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.sms_appointments.findFirst({
      where: { id: appointmentId, organizationId: ctx.organizationId },
      select: { id: true, branchId: true, notes: true, status: true },
    });
    if (!existing) {
      throw new NotFoundException('Appointment not found in this organization.');
    }
    AppointmentAccessHelper.assertBranchAccess(ctx, existing.branchId);

    if (['completed', 'cancelled', 'no_show'].includes(existing.status)) {
      throw new BadRequestException({
        code: 'TERMINAL_APPOINTMENT',
        message: 'Cannot edit notes on a completed, cancelled, or no-show appointment.',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.sms_appointments.update({
        where: { id: appointmentId },
        data: { notes: dto.notes !== undefined ? dto.notes?.trim() || null : existing.notes },
      });

      await AppointmentAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'APPOINTMENT_NOTES_UPDATED',
        { notes: existing.notes },
        { notes: dto.notes ?? existing.notes },
        ipAddress,
      );
    });

    return this.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Task 18.2: Adds a service line item to an existing non-terminal appointment and recalculates overall start/end times.
   */
  async addServiceLineItem(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    dto: AddAppointmentServiceLineDto,
    ipAddress?: string,
  ) {
    await this.runInRetryableTransaction(async (tx) => {
      const appt = await tx.sms_appointments.findFirst({
        where: { id: appointmentId, organizationId: ctx.organizationId },
        include: {
          appointmentServices: {
            orderBy: { sequenceOrder: 'asc' },
            include: {
              appointmentServiceAddons: true,
              resourceBookings: true,
            },
          },
        },
      });
      if (!appt) {
        throw new NotFoundException('Appointment not found in this organization.');
      }
      AppointmentAccessHelper.assertBranchAccess(ctx, appt.branchId);

      if (!['pending', 'confirmed', 'checked_in'].includes(appt.status)) {
        throw new BadRequestException({
          code: 'APPOINTMENT_NOT_EDITABLE',
          message: `Cannot add services when appointment is in "${appt.status}" status.`,
        });
      }

      const dateStr = formatDate(appt.appointmentDate);
      const startLocal = utcToLocalComponents(appt.startTime, ctx.timezone).timeStr;
      const lastLine = appt.appointmentServices[appt.appointmentServices.length - 1];
      const defaultNextStart = lastLine
        ? utcToLocalComponents(lastLine.scheduledEndTime, ctx.timezone).timeStr
        : startLocal;

      const requestedStart = dto.scheduledStartTime || defaultNextStart;
      const singleLinePlan = await this.availabilityService.validateAndResolveBookingPlanInTx(
        tx,
        {
          organizationId: ctx.organizationId,
          branchId: appt.branchId,
          customerId: appt.customerId,
          appointmentDateStr: dateStr,
          startTimeStr: requestedStart,
          channel: 'staff_desk',
          services: [
            {
              serviceId: dto.serviceId,
              staffId: dto.staffId,
              preferredResourceId: dto.preferredResourceId,
              addons: dto.addons,
            },
          ],
          excludeAppointmentId: appt.id,
        },
      );

      const line = singleLinePlan.lines[0];
      const nextOrder =
        appt.appointmentServices.reduce((m, l) => Math.max(m, l.sequenceOrder), 0) + 1;

      const lineRecord = await tx.sms_appointmentServices.create({
        data: {
          organizationId: ctx.organizationId,
          appointmentId: appt.id,
          serviceId: line.serviceId,
          staffId: line.staffId,
          scheduledStartTime: line.scheduledStartTime,
          scheduledEndTime: line.scheduledEndTime,
          durationMinutesSnapshot: line.durationMinutesSnapshot,
          priceAmountSnapshot: line.priceAmountSnapshot,
          sequenceOrder: nextOrder,
          status: 'scheduled',
          isActiveBooking: true,
          packageUsageLogId: dto.packageUsageLogId || null,
        },
        select: { id: true },
      });

      if (line.addons.length > 0) {
        await tx.sms_appointmentServiceAddons.createMany({
          data: line.addons.map((a) => ({
            organizationId: ctx.organizationId,
            appointmentServiceId: lineRecord.id,
            addonId: a.addonId,
            addonTypeSnapshot: a.addonTypeSnapshot,
            quantity: a.quantity,
            priceAmountSnapshot: a.priceAmountSnapshot,
            durationMinutesSnapshot: a.durationMinutesSnapshot,
          })),
        });
      }

      if (line.resources.length > 0) {
        await tx.sms_appointmentResourceBookings.createMany({
          data: line.resources.map((r) => ({
            organizationId: ctx.organizationId,
            branchId: appt.branchId,
            appointmentServiceId: lineRecord.id,
            resourceId: r.resourceId,
            startTime: line.scheduledStartTime,
            endTime: line.scheduledEndTime,
            isActiveBooking: true,
            isReleased: false,
            needsReassignment: false,
          })),
        });
      }

      await this.recalculateParentTimesInTx(tx, appt.id);

      await AppointmentAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'APPOINTMENT_SERVICE_ADDED',
        null,
        { appointmentId: appt.id, serviceId: line.serviceId, staffId: line.staffId },
        ipAddress,
      );
    });

    return this.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Task 18.2 & 18.4: Removes a service line item, releases its resources, and recalculates parent start/end times.
   */
  async removeServiceLineItem(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    lineItemId: string,
    ipAddress?: string,
  ) {
    await this.runInRetryableTransaction(async (tx) => {
      const appt = await tx.sms_appointments.findFirst({
        where: { id: appointmentId, organizationId: ctx.organizationId },
        include: {
          appointmentServices: {
            orderBy: { sequenceOrder: 'asc' },
          },
        },
      });
      if (!appt) {
        throw new NotFoundException('Appointment not found in this organization.');
      }
      AppointmentAccessHelper.assertBranchAccess(ctx, appt.branchId);

      if (!['pending', 'confirmed', 'checked_in'].includes(appt.status)) {
        throw new BadRequestException({
          code: 'APPOINTMENT_NOT_EDITABLE',
          message: `Cannot remove services when appointment is in "${appt.status}" status.`,
        });
      }

      const targetLine = appt.appointmentServices.find((l) => l.id === lineItemId);
      if (!targetLine) {
        throw new NotFoundException('Service line item not found on this appointment.');
      }

      if (appt.appointmentServices.length <= 1) {
        throw new BadRequestException({
          code: 'CANNOT_REMOVE_LAST_SERVICE',
          message: 'Cannot remove the only service in an appointment. Cancel the appointment instead.',
        });
      }

      if (targetLine.status !== 'scheduled') {
        throw new BadRequestException({
          code: 'LINE_ITEM_ALREADY_STARTED',
          message: 'Cannot remove a service that is already in progress or completed.',
        });
      }

      await tx.sms_appointmentServices.delete({
        where: { id: targetLine.id },
      });

      await this.recalculateParentTimesInTx(tx, appt.id);

      await AppointmentAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'APPOINTMENT_SERVICE_REMOVED',
        { lineItemId: targetLine.id, serviceId: targetLine.serviceId },
        null,
        ipAddress,
      );
    });

    return this.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Recomputes parent appointment startTime/endTime from active (non-skipped) line items.
   */
  async recalculateParentTimesInTx(
    tx: Prisma.TransactionClient,
    appointmentId: string,
  ): Promise<void> {
    const lines = await tx.sms_appointmentServices.findMany({
      where: { appointmentId },
      orderBy: { scheduledStartTime: 'asc' },
      select: {
        scheduledStartTime: true,
        scheduledEndTime: true,
        status: true,
      },
    });
    const activeLines = lines.filter((l) => l.status !== 'skipped');
    const sourceLines = activeLines.length > 0 ? activeLines : lines;
    if (sourceLines.length === 0) return;

    let minStart = sourceLines[0].scheduledStartTime;
    let maxEnd = sourceLines[0].scheduledEndTime;
    for (const l of sourceLines) {
      if (l.scheduledStartTime < minStart) minStart = l.scheduledStartTime;
      if (l.scheduledEndTime > maxEnd) maxEnd = l.scheduledEndTime;
    }

    await tx.sms_appointments.update({
      where: { id: appointmentId },
      data: { startTime: minStart, endTime: maxEnd },
    });
  }

  /**
   * Task 18.4: Branch Manager reassigns a resource booking flagged by maintenance.
   */
  async reassignResourceBooking(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    bookingId: string,
    dto: ReassignResourceBookingDto,
    ipAddress?: string,
  ) {
    await this.runInRetryableTransaction(async (tx) => {
      const booking = await tx.sms_appointmentResourceBookings.findFirst({
        where: {
          id: bookingId,
          organizationId: ctx.organizationId,
          appointmentService: { appointmentId },
        },
        include: {
          resource: { select: { id: true, label: true, resourceTypeId: true } },
          appointmentService: {
            select: {
              id: true,
              serviceId: true,
              appointment: {
                select: { id: true, branchId: true, status: true, appointmentDate: true },
              },
            },
          },
        },
      });

      if (!booking) {
        throw new NotFoundException('Resource booking record not found for this appointment.');
      }

      const branchId = booking.appointmentService.appointment.branchId;
      AppointmentAccessHelper.assertBranchAccess(ctx, branchId);

      const newResource = await tx.sms_resources.findFirst({
        where: {
          id: dto.newResourceId,
          organizationId: ctx.organizationId,
          branchId,
          deletedAt: null,
        },
        select: { id: true, label: true, status: true, capacity: true, resourceTypeId: true },
      });

      if (!newResource) {
        throw new NotFoundException('Selected replacement resource was not found at this branch.');
      }

      if (newResource.status !== sms_resources_status.active) {
        throw new BadRequestException({
          code: 'RESOURCE_NOT_ACTIVE',
          message: `Replacement resource "${newResource.label}" is currently ${newResource.status.replace('_', ' ')}.`,
        });
      }

      // Verify resource type compatibility with the service
      const reqTypes = await tx.sms_serviceRequiredResources.findMany({
        where: { serviceId: booking.appointmentService.serviceId },
        select: { resourceTypeId: true },
      });
      if (
        reqTypes.length > 0 &&
        !reqTypes.some((r) => r.resourceTypeId === newResource.resourceTypeId)
      ) {
        throw new BadRequestException({
          code: 'INCOMPATIBLE_RESOURCE_TYPE',
          message: `Resource "${newResource.label}" does not match the service's required resource type.`,
        });
      }

      const lockKey = `appt_resource:${ctx.organizationId}:${newResource.id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      const overlappingCount = await tx.sms_appointmentResourceBookings.count({
        where: {
          organizationId: ctx.organizationId,
          resourceId: newResource.id,
          isActiveBooking: true,
          isReleased: false,
          id: { not: booking.id },
          startTime: { lt: booking.endTime },
          endTime: { gt: booking.startTime },
        },
      });

      if (overlappingCount >= newResource.capacity) {
        throw new ConflictException({
          code: 'RESOURCE_CONFLICT',
          message: `Resource "${newResource.label}" is already occupied during this time slot.`,
        });
      }

      await tx.sms_appointmentResourceBookings.update({
        where: { id: booking.id },
        data: {
          resourceId: newResource.id,
          needsReassignment: false,
        },
      });

      const remainingFlagged = await tx.sms_appointmentResourceBookings.count({
        where: {
          appointmentService: { appointmentId },
          isActiveBooking: true,
          isReleased: false,
          needsReassignment: true,
        },
      });

      await tx.sms_appointments.update({
        where: { id: appointmentId },
        data: { needsResourceReassignment: remainingFlagged > 0 },
      });

      await AppointmentAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'APPOINTMENT_RESOURCE_REASSIGNED',
        { bookingId: booking.id, oldResourceId: booking.resourceId, oldLabel: booking.resource.label },
        {
          bookingId: booking.id,
          newResourceId: newResource.id,
          newLabel: newResource.label,
          note: dto.note || null,
        },
        ipAddress,
      );
    });

    return this.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Read & Update Organization/Branch Appointment Policies (Tasks 18.5–18.7).
   */
  async getPolicies(ctx: AppointmentRoleContext, branchId?: string) {
    if (branchId) {
      AppointmentAccessHelper.assertBranchAccess(ctx, branchId);
    }

    const [orgSettings, branchSettings] = await Promise.all([
      this.prisma.sms_organizationSettings.findUnique({
        where: { organizationId: ctx.organizationId },
        select: {
          appointmentConfirmationMode: true,
          noShowRiskWindowDays: true,
          noShowRiskThreshold: true,
          timezone: true,
          currencyCode: true,
        },
      }),
      branchId
        ? this.prisma.sms_branchSettings.findUnique({
            where: { branchId },
          })
        : Promise.resolve(null),
    ]);

    return {
      organizationId: ctx.organizationId,
      branchId: branchId ?? null,
      appointmentConfirmationMode: orgSettings?.appointmentConfirmationMode ?? 'auto',
      noShowRiskWindowDays: orgSettings?.noShowRiskWindowDays ?? 90,
      noShowRiskThreshold: orgSettings?.noShowRiskThreshold ?? 2,
      timezone: orgSettings?.timezone ?? 'Asia/Kolkata',
      currencyCode: orgSettings?.currencyCode ?? 'INR',
      branchPolicy: branchSettings
        ? {
            onlineBookingEnabled: branchSettings.onlineBookingEnabled,
            minBookingLeadMinutes: branchSettings.minBookingLeadMinutes,
            maxBookingAdvanceDays: branchSettings.maxBookingAdvanceDays,
            rescheduleCutoffMinutes: branchSettings.rescheduleCutoffMinutes,
            cancellationCutoffMinutes: branchSettings.cancellationCutoffMinutes,
            cancellationFeeAmount:
              branchSettings.cancellationFeeAmount !== null
                ? Number(branchSettings.cancellationFeeAmount)
                : null,
            noShowGracePeriodMinutes: branchSettings.noShowGracePeriodMinutes,
            noShowFeeAmount:
              branchSettings.noShowFeeAmount !== null
                ? Number(branchSettings.noShowFeeAmount)
                : null,
            cancellationPolicyText: branchSettings.cancellationPolicyText,
          }
        : null,
    };
  }

  async updatePolicies(
    ctx: AppointmentRoleContext,
    dto: UpdateAppointmentPoliciesDto,
    ipAddress?: string,
  ) {
    if (dto.branchId) {
      AppointmentAccessHelper.assertBranchAccess(ctx, dto.branchId);
      const branch = await this.prisma.sms_branches.findFirst({
        where: { id: dto.branchId, organizationId: ctx.organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found in this organization.');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      if (
        dto.appointmentConfirmationMode !== undefined ||
        dto.noShowRiskWindowDays !== undefined ||
        dto.noShowRiskThreshold !== undefined
      ) {
        await tx.sms_organizationSettings.upsert({
          where: { organizationId: ctx.organizationId },
          create: {
            organizationId: ctx.organizationId,
            appointmentConfirmationMode: dto.appointmentConfirmationMode ?? 'auto',
            noShowRiskWindowDays: dto.noShowRiskWindowDays ?? 90,
            noShowRiskThreshold: dto.noShowRiskThreshold ?? 2,
          },
          update: {
            ...(dto.appointmentConfirmationMode !== undefined
              ? { appointmentConfirmationMode: dto.appointmentConfirmationMode }
              : {}),
            ...(dto.noShowRiskWindowDays !== undefined
              ? { noShowRiskWindowDays: dto.noShowRiskWindowDays }
              : {}),
            ...(dto.noShowRiskThreshold !== undefined
              ? { noShowRiskThreshold: dto.noShowRiskThreshold }
              : {}),
          },
        });
      }

      if (dto.branchId) {
        await tx.sms_branchSettings.upsert({
          where: { branchId: dto.branchId },
          create: {
            branchId: dto.branchId,
            onlineBookingEnabled: dto.onlineBookingEnabled ?? true,
            minBookingLeadMinutes: dto.minBookingLeadMinutes ?? 0,
            maxBookingAdvanceDays: dto.maxBookingAdvanceDays ?? 90,
            rescheduleCutoffMinutes: dto.rescheduleCutoffMinutes ?? 120,
            cancellationCutoffMinutes: dto.cancellationCutoffMinutes ?? 120,
            cancellationFeeAmount:
              dto.cancellationFeeAmount !== undefined && dto.cancellationFeeAmount !== null
                ? new Prisma.Decimal(dto.cancellationFeeAmount.toFixed(2))
                : null,
            noShowGracePeriodMinutes: dto.noShowGracePeriodMinutes ?? 15,
            noShowFeeAmount:
              dto.noShowFeeAmount !== undefined && dto.noShowFeeAmount !== null
                ? new Prisma.Decimal(dto.noShowFeeAmount.toFixed(2))
                : null,
            cancellationPolicyText: dto.cancellationPolicyText ?? null,
          },
          update: {
            ...(dto.onlineBookingEnabled !== undefined
              ? { onlineBookingEnabled: dto.onlineBookingEnabled }
              : {}),
            ...(dto.minBookingLeadMinutes !== undefined
              ? { minBookingLeadMinutes: dto.minBookingLeadMinutes }
              : {}),
            ...(dto.maxBookingAdvanceDays !== undefined
              ? { maxBookingAdvanceDays: dto.maxBookingAdvanceDays }
              : {}),
            ...(dto.rescheduleCutoffMinutes !== undefined
              ? { rescheduleCutoffMinutes: dto.rescheduleCutoffMinutes }
              : {}),
            ...(dto.cancellationCutoffMinutes !== undefined
              ? { cancellationCutoffMinutes: dto.cancellationCutoffMinutes }
              : {}),
            ...(dto.cancellationFeeAmount !== undefined
              ? {
                  cancellationFeeAmount:
                    dto.cancellationFeeAmount !== null
                      ? new Prisma.Decimal(dto.cancellationFeeAmount.toFixed(2))
                      : null,
                }
              : {}),
            ...(dto.noShowGracePeriodMinutes !== undefined
              ? { noShowGracePeriodMinutes: dto.noShowGracePeriodMinutes }
              : {}),
            ...(dto.noShowFeeAmount !== undefined
              ? {
                  noShowFeeAmount:
                    dto.noShowFeeAmount !== null
                      ? new Prisma.Decimal(dto.noShowFeeAmount.toFixed(2))
                      : null,
                }
              : {}),
            ...(dto.cancellationPolicyText !== undefined
              ? { cancellationPolicyText: dto.cancellationPolicyText }
              : {}),
          },
        });
      }

      await AppointmentAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'APPOINTMENT_POLICIES_UPDATED',
        null,
        dto,
        ipAddress,
      );
    });

    return this.getPolicies(ctx, dto.branchId);
  }
}
