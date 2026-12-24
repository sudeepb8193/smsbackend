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
  sms_appointmentCancellations_reason,
  sms_appointmentServices_status,
  sms_appointments_status,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
} from '@prisma/client';
import {
  CUSTOMER_CRM_INGESTION_SERVICE,
  type ICustomerCrmIngestionService,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { PrismaService } from '../../../database/prisma.service';
import { formatDate } from '../../staff-scheduling/utils/time-range.util';
import {
  CancelAppointmentDto,
  CheckInAppointmentDto,
  MarkNoShowDto,
  RescheduleAppointmentDto,
  TransitionAppointmentStatusDto,
  UpdateAppointmentServiceStatusDto,
  WaiveAppointmentFeeDto,
} from '../dto/appointment-actions.dto';
import {
  AppointmentAccessHelper,
  AppointmentRoleContext,
} from '../utils/appointment-access.helper';
import { utcToLocalComponents } from '../utils/appointment-timezone.util';
import { AppointmentAvailabilityService } from './appointment-availability.service';
import { AppointmentNotificationService } from './appointment-notification.service';
import { AppointmentsService } from './appointments.service';

const EARLY_CHECKIN_THRESHOLD_MINUTES = 30;

const ALLOWED_STATUS_TRANSITIONS: Record<
  sms_appointments_status,
  sms_appointments_status[]
> = {
  pending: [
    sms_appointments_status.confirmed,
    sms_appointments_status.checked_in,
  ],
  confirmed: [
    sms_appointments_status.checked_in,
    sms_appointments_status.in_progress,
  ],
  checked_in: [
    sms_appointments_status.in_progress,
    sms_appointments_status.completed,
  ],
  in_progress: [sms_appointments_status.completed],
  completed: [],
  cancelled: [],
  no_show: [],
};

const TERMINAL_STATUSES: sms_appointments_status[] = [
  sms_appointments_status.completed,
  sms_appointments_status.cancelled,
  sms_appointments_status.no_show,
];

@Injectable()
export class AppointmentLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointmentsService: AppointmentsService,
    private readonly availabilityService: AppointmentAvailabilityService,
    private readonly notificationService: AppointmentNotificationService,
    @Optional()
    @Inject(CUSTOMER_CRM_INGESTION_SERVICE)
    private readonly crmIngestion?: ICustomerCrmIngestionService,
  ) {}

  private async resolveOrgCurrency(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<{ currencyCode: string; currencyDecimalPlaces: 0 | 2 }> {
    const settings = await tx.sms_organizationSettings.findUnique({
      where: { organizationId },
      select: { currencyCode: true, currencyDecimalPlaces: true },
    });
    return {
      currencyCode: (settings?.currencyCode || 'INR').trim().toUpperCase(),
      currencyDecimalPlaces: settings?.currencyDecimalPlaces === 0 ? 0 : 2,
    };
  }

  private assertCanMutateAppointment(
    ctx: AppointmentRoleContext,
    appt: {
      branchId: string;
      customerId: string;
      appointmentServices: Array<{ staffId: string | null }>;
    },
    allowCustomerOwner = false,
  ): void {
    if (AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      if (!allowCustomerOwner || !ctx.customerId || appt.customerId !== ctx.customerId) {
        throw new ForbiddenException({
          code: 'APPOINTMENT_ACCESS_DENIED',
          message: 'You are only permitted to act on your own appointments.',
        });
      }
      return;
    }

    if (AppointmentAccessHelper.isStrictServiceStaffOnly(ctx)) {
      const assigned = appt.appointmentServices.some(
        (s) => s.staffId === ctx.staffId,
      );
      if (!assigned) {
        throw new ForbiddenException({
          code: 'APPOINTMENT_ACCESS_DENIED',
          message: 'You are only permitted to act on appointments assigned to you.',
        });
      }
      return;
    }

    AppointmentAccessHelper.assertBranchAccess(ctx, appt.branchId);
  }

  private canWaiveFees(ctx: AppointmentRoleContext): boolean {
    if (AppointmentAccessHelper.isStrictCustomerOnly(ctx)) return false;
    if (ctx.isSuperAdmin || ctx.isOwner) return true;
    return (
      ctx.permissionKeys.includes('appointments.waive_fee') ||
      ctx.permissionKeys.includes('appointments.manage') ||
      ctx.permissionKeys.includes('appointments.approve')
    );
  }

  /**
   * Task 18.5: Customer or staff confirmation + generic validated lifecycle transitions.
   */
  async transitionStatus(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    dto: TransitionAppointmentStatusDto,
    options?: { allowCustomerConfirmOnly?: boolean; ipAddress?: string },
  ) {
    const isPortalCustomer = AppointmentAccessHelper.isStrictCustomerOnly(ctx);
    if (
      isPortalCustomer &&
      (!options?.allowCustomerConfirmOnly ||
        dto.status !== sms_appointments_status.confirmed)
    ) {
      throw new ForbiddenException({
        code: 'PORTAL_STATUS_TRANSITION_FORBIDDEN',
        message: 'Customers can only confirm pending appointments through the portal.',
      });
    }

    if (dto.status === sms_appointments_status.checked_in) {
      return this.checkIn(ctx, appointmentId, { note: dto.note }, options?.ipAddress);
    }
    if (dto.status === sms_appointments_status.cancelled) {
      throw new BadRequestException({
        code: 'USE_CANCEL_ENDPOINT',
        message: 'Use the cancellation workflow to cancel an appointment with a mandatory reason.',
      });
    }
    if (dto.status === sms_appointments_status.no_show) {
      throw new BadRequestException({
        code: 'USE_NO_SHOW_ENDPOINT',
        message: 'Use the no-show workflow to mark an appointment as no-show.',
      });
    }

    const updatedInfo = await this.appointmentsService.runInRetryableTransaction(
      async (tx) => {
        const appt = await tx.sms_appointments.findFirst({
          where: { id: appointmentId, organizationId: ctx.organizationId },
          include: {
            customer: { select: { id: true, fullName: true, email: true } },
            branch: { select: { id: true, name: true } },
            appointmentServices: {
              select: { id: true, staffId: true, priceAmountSnapshot: true },
            },
          },
        });

        if (!appt) {
          throw new NotFoundException('Appointment not found in this organization.');
        }

        this.assertCanMutateAppointment(ctx, appt, Boolean(options?.allowCustomerConfirmOnly));

        if (TERMINAL_STATUSES.includes(appt.status)) {
          throw new BadRequestException({
            code: 'TERMINAL_STATUS_LOCKED',
            message: `Appointment ${appt.appointmentCode} is already ${appt.status} and cannot be reopened or changed.`,
          });
        }

        const allowedNext = ALLOWED_STATUS_TRANSITIONS[appt.status] || [];
        if (!allowedNext.includes(dto.status)) {
          throw new BadRequestException({
            code: 'INVALID_STATUS_TRANSITION',
            message: `Cannot transition appointment from "${appt.status}" to "${dto.status}".`,
          });
        }

        const now = new Date();
        const isCompleted = dto.status === sms_appointments_status.completed;
        const isConfirmed = dto.status === sms_appointments_status.confirmed;

        await tx.sms_appointments.update({
          where: { id: appt.id },
          data: {
            status: dto.status,
            ...(isConfirmed && !appt.confirmedAt ? { confirmedAt: now } : {}),
          },
        });

        if (isCompleted) {
          await tx.sms_appointmentServices.updateMany({
            where: { appointmentId: appt.id },
            data: { isActiveBooking: false },
          });
          await tx.sms_appointmentResourceBookings.updateMany({
            where: { appointmentService: { appointmentId: appt.id } },
            data: { isActiveBooking: false, isReleased: true },
          });

          if (this.crmIngestion) {
            const currency = await this.resolveOrgCurrency(tx, ctx.organizationId);
            await this.crmIngestion.recordEventInTx(tx, {
              organizationId: ctx.organizationId,
              customerId: appt.customerId,
              branchId: appt.branchId,
              eventType: sms_customerTimelineEvents_eventType.appointment_completed,
              eventCategory: sms_customerTimelineEvents_category.bookings,
              sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
              isPortalEligible: true,
              eventSourceModule: 'appointments',
              sourceRecordId: appt.id,
              idempotencyKey: `appt:completed:${appt.id}`,
              eventSummary: `Appointment ${appt.appointmentCode} completed`,
              currencyCode: currency.currencyCode,
              currencyDecimalPlaces: currency.currencyDecimalPlaces,
              metadata: { appointmentCode: appt.appointmentCode },
              occurredAt: now,
              actorUserId: ctx.userId,
              metricsDelta: {
                currencyCode: currency.currencyCode,
                currencyDecimalPlaces: currency.currencyDecimalPlaces,
                completedApptDelta: 1,
                visitDelta: 1,
                visitDate: appt.appointmentDate,
              },
            });
          }
        }

        await tx.sms_appointmentStatusLogs.create({
          data: {
            organizationId: ctx.organizationId,
            appointmentId: appt.id,
            fromStatus: appt.status,
            toStatus: dto.status,
            changedById: isPortalCustomer ? null : ctx.userId,
            note: dto.note?.trim() || null,
            changedAt: now,
          },
        });

        await AppointmentAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          ctx.userId,
          `APPOINTMENT_STATUS_${dto.status.toUpperCase()}`,
          { status: appt.status },
          { status: dto.status, note: dto.note || null },
          options?.ipAddress,
        );

        return {
          appointmentCode: appt.appointmentCode,
          branchId: appt.branchId,
          branchName: appt.branch.name,
          customerEmail: appt.customer.email,
          customerName: appt.customer.fullName,
          fromStatus: appt.status,
          toStatus: dto.status,
        };
      },
    );

    if (updatedInfo.toStatus === sms_appointments_status.confirmed) {
      await this.notificationService.dispatch({
        organizationId: ctx.organizationId,
        branchId: updatedInfo.branchId,
        appointmentId,
        appointmentCode: updatedInfo.appointmentCode,
        eventType: 'APPOINTMENT_CONFIRMED',
        recipientEmail: updatedInfo.customerEmail,
        recipientName: updatedInfo.customerName,
        subject: `Appointment Confirmed — ${updatedInfo.appointmentCode}`,
        message: `Your appointment ${updatedInfo.appointmentCode} at ${updatedInfo.branchName} is now confirmed.`,
      });
    }

    return this.appointmentsService.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Task 18.5: Front Desk / authorized staff Check-In with early-arrival flagging.
   */
  async checkIn(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    dto: CheckInAppointmentDto,
    ipAddress?: string,
  ) {
    if (AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      throw new ForbiddenException('Customers cannot check themselves in.');
    }

    const result = await this.appointmentsService.runInRetryableTransaction(
      async (tx) => {
        const appt = await tx.sms_appointments.findFirst({
          where: { id: appointmentId, organizationId: ctx.organizationId },
          include: {
            customer: { select: { id: true, fullName: true, email: true } },
            branch: { select: { id: true, name: true } },
            appointmentServices: { select: { staffId: true } },
          },
        });

        if (!appt) {
          throw new NotFoundException('Appointment not found in this organization.');
        }

        this.assertCanMutateAppointment(ctx, appt, false);

        if (TERMINAL_STATUSES.includes(appt.status)) {
          throw new BadRequestException({
            code: 'TERMINAL_STATUS_LOCKED',
            message: `Cannot check in an appointment that is already ${appt.status}.`,
          });
        }

        if (
          appt.status !== sms_appointments_status.pending &&
          appt.status !== sms_appointments_status.confirmed
        ) {
          throw new BadRequestException({
            code: 'INVALID_CHECKIN_STATUS',
            message: `Appointment is currently "${appt.status}" and cannot be checked in.`,
          });
        }

        const now = new Date();
        const minutesBeforeStart = (appt.startTime.getTime() - now.getTime()) / 60000;
        const isEarlyCheckIn = minutesBeforeStart > EARLY_CHECKIN_THRESHOLD_MINUTES;
        const noteText =
          dto.note?.trim() ||
          (isEarlyCheckIn
            ? `Early check-in (${Math.round(minutesBeforeStart)} min before scheduled start)`
            : 'Checked in at reception');

        await tx.sms_appointments.update({
          where: { id: appt.id },
          data: {
            status: sms_appointments_status.checked_in,
            checkedInAt: now,
            isEarlyCheckIn,
            ...(appt.confirmedAt ? {} : { confirmedAt: now }),
          },
        });

        await tx.sms_appointmentStatusLogs.create({
          data: {
            organizationId: ctx.organizationId,
            appointmentId: appt.id,
            fromStatus: appt.status,
            toStatus: sms_appointments_status.checked_in,
            changedById: ctx.userId,
            note: noteText.slice(0, 255),
            changedAt: now,
          },
        });

        await AppointmentAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          ctx.userId,
          'APPOINTMENT_CHECKED_IN',
          { status: appt.status },
          { status: sms_appointments_status.checked_in, isEarlyCheckIn },
          ipAddress,
        );

        return {
          appointmentCode: appt.appointmentCode,
          branchId: appt.branchId,
          customerName: appt.customer.fullName,
          isEarlyCheckIn,
          minutesEarly: isEarlyCheckIn ? Math.round(minutesBeforeStart) : 0,
        };
      },
    );

    await this.notificationService.dispatch({
      organizationId: ctx.organizationId,
      branchId: result.branchId,
      appointmentId,
      appointmentCode: result.appointmentCode,
      eventType: 'APPOINTMENT_CHECKED_IN',
      subject: `Customer Checked In — ${result.appointmentCode}`,
      message: result.isEarlyCheckIn
        ? `${result.customerName} checked in early (${result.minutesEarly} min before start) for ${result.appointmentCode}.`
        : `${result.customerName} checked in for ${result.appointmentCode}.`,
    });

    const detail = await this.appointmentsService.getAppointmentById(ctx, appointmentId);
    return {
      ...detail,
      earlyCheckInWarning: result.isEarlyCheckIn
        ? `Customer checked in ${result.minutesEarly} minutes earlier than scheduled start.`
        : null,
    };
  }

  /**
   * Task 18.2 / 18.5: Independent per-service line-item status progression (feeding Module 21).
   */
  async updateServiceLineStatus(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    lineItemId: string,
    dto: UpdateAppointmentServiceStatusDto,
    ipAddress?: string,
  ) {
    if (AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      throw new ForbiddenException('Customers cannot update service execution status.');
    }

    await this.appointmentsService.runInRetryableTransaction(async (tx) => {
      const appt = await tx.sms_appointments.findFirst({
        where: { id: appointmentId, organizationId: ctx.organizationId },
        include: {
          appointmentServices: true,
        },
      });
      if (!appt) {
        throw new NotFoundException('Appointment not found in this organization.');
      }

      if (TERMINAL_STATUSES.includes(appt.status)) {
        throw new BadRequestException({
          code: 'TERMINAL_STATUS_LOCKED',
          message: `Cannot modify service line items when appointment is "${appt.status}".`,
        });
      }

      const line = appt.appointmentServices.find((l) => l.id === lineItemId);
      if (!line) {
        throw new NotFoundException('Service line item not found on this appointment.');
      }

      if (AppointmentAccessHelper.isStrictServiceStaffOnly(ctx)) {
        if (line.staffId !== ctx.staffId) {
          throw new ForbiddenException({
            code: 'LINE_ITEM_ACCESS_DENIED',
            message: 'You may only update service items assigned to you.',
          });
        }
      } else {
        AppointmentAccessHelper.assertBranchAccess(ctx, appt.branchId);
      }

      const allowedLineNext: Record<
        sms_appointmentServices_status,
        sms_appointmentServices_status[]
      > = {
        scheduled: [
          sms_appointmentServices_status.in_progress,
          sms_appointmentServices_status.completed,
          sms_appointmentServices_status.skipped,
        ],
        in_progress: [
          sms_appointmentServices_status.completed,
          sms_appointmentServices_status.skipped,
        ],
        completed: [],
        skipped: [],
      };

      if (!allowedLineNext[line.status].includes(dto.status)) {
        throw new BadRequestException({
          code: 'INVALID_LINE_STATUS_TRANSITION',
          message: `Cannot transition service line from "${line.status}" to "${dto.status}".`,
        });
      }

      if (dto.status === sms_appointmentServices_status.skipped) {
        const remainingNonSkipped = appt.appointmentServices.filter(
          (l) => l.id !== line.id && l.status !== sms_appointmentServices_status.skipped,
        );
        if (remainingNonSkipped.length === 0) {
          throw new BadRequestException({
            code: 'CANNOT_SKIP_ALL_SERVICES',
            message: 'Cannot skip the last active service. Cancel the appointment instead.',
          });
        }
      }

      const isSkipped = dto.status === sms_appointmentServices_status.skipped;

      await tx.sms_appointmentServices.update({
        where: { id: line.id },
        data: {
          status: dto.status,
          ...(isSkipped ? { isActiveBooking: false } : {}),
        },
      });

      if (isSkipped) {
        await tx.sms_appointmentResourceBookings.updateMany({
          where: { appointmentServiceId: line.id },
          data: { isActiveBooking: false, isReleased: true, needsReassignment: false },
        });
        await this.appointmentsService.recalculateParentTimesInTx(tx, appt.id);
      }

      await AppointmentAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'APPOINTMENT_LINE_STATUS_UPDATED',
        { lineItemId: line.id, status: line.status },
        { lineItemId: line.id, status: dto.status, note: dto.note || null },
        ipAddress,
      );
    });

    return this.appointmentsService.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Task 18.6: Atomic appointment rescheduling preserving services, add-ons, and staff where available.
   */
  async rescheduleAppointment(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    dto: RescheduleAppointmentDto,
    options?: { isPortal?: boolean; ipAddress?: string },
  ) {
    const isPortal =
      Boolean(options?.isPortal) || AppointmentAccessHelper.isStrictCustomerOnly(ctx);

    const outcome = await this.appointmentsService.runInRetryableTransaction(
      async (tx) => {
        const appt = await tx.sms_appointments.findFirst({
          where: { id: appointmentId, organizationId: ctx.organizationId },
          include: {
            customer: { select: { id: true, fullName: true, email: true } },
            branch: {
              select: {
                id: true,
                name: true,
                branchContact: { select: { phoneCountryCode: true, phoneNumber: true } },
              },
            },
            appointmentServices: {
              where: { status: { not: sms_appointmentServices_status.skipped } },
              orderBy: { sequenceOrder: 'asc' },
              include: {
                appointmentServiceAddons: true,
                resourceBookings: {
                  include: {
                    resource: { select: { id: true, status: true } },
                  },
                },
              },
            },
          },
        });

        if (!appt) {
          throw new NotFoundException('Appointment not found in this organization.');
        }

        this.assertCanMutateAppointment(ctx, appt, true);

        if (
          !['pending', 'confirmed', 'checked_in'].includes(appt.status)
        ) {
          throw new BadRequestException({
            code: 'APPOINTMENT_CANNOT_RESCHEDULE',
            message: `Cannot reschedule an appointment in "${appt.status}" status.`,
          });
        }

        if (appt.appointmentServices.length === 0) {
          throw new BadRequestException('Appointment has no active service line items to reschedule.');
        }

        const branchSettings = await tx.sms_branchSettings.findUnique({
          where: { branchId: appt.branchId },
          select: { rescheduleCutoffMinutes: true },
        });
        const cutoffMinutes = branchSettings?.rescheduleCutoffMinutes ?? 120;
        const now = new Date();
        const minutesUntilStart = (appt.startTime.getTime() - now.getTime()) / 60000;
        const insideCutoff = minutesUntilStart < cutoffMinutes;
        let cutoffOverridden = false;

        if (insideCutoff) {
          if (isPortal) {
            const contactPhone = appt.branch.branchContact?.phoneNumber
              ? `${appt.branch.branchContact.phoneCountryCode || ''} ${appt.branch.branchContact.phoneNumber}`.trim()
              : null;
            throw new BadRequestException({
              code: 'RESCHEDULE_CUTOFF_PASSED',
              message: contactPhone
                ? `Online rescheduling closes ${cutoffMinutes} minutes before the appointment. Please call ${appt.branch.name} directly at ${contactPhone}.`
                : `Online rescheduling closes ${cutoffMinutes} minutes before the appointment. Please contact ${appt.branch.name} directly.`,
            });
          }

          if (!dto.overrideCutoff) {
            throw new BadRequestException({
              code: 'RESCHEDULE_CUTOFF_EXCEEDED',
              message: `This appointment is within the ${cutoffMinutes}-minute reschedule cutoff. Enable cutoff override with a reason to proceed.`,
            });
          }

          if (!dto.reason?.trim()) {
            throw new BadRequestException({
              code: 'OVERRIDE_REASON_REQUIRED',
              message: 'A mandatory reason is required to override the reschedule cutoff.',
            });
          }

          cutoffOverridden = true;
        }

        const staffOverrideMap = new Map(
          (dto.staffOverrides || []).map((o) => [o.lineItemId, o]),
        );

        const planInputs = appt.appointmentServices.map((line) => {
          const override = staffOverrideMap.get(line.id);
          const existingBooking = line.resourceBookings[0];
          const existingResourceHealthy =
            existingBooking &&
            !existingBooking.needsReassignment &&
            existingBooking.resource?.status === 'active';
          return {
            serviceId: line.serviceId,
            staffId: override?.staffId ?? line.staffId,
            preferredResourceId:
              override?.preferredResourceId ??
              (existingResourceHealthy ? existingBooking.resourceId : null),
            sequenceOrder: line.sequenceOrder,
            addons: line.appointmentServiceAddons.map((a) => ({
              addonId: a.addonId,
              quantity: a.quantity,
            })),
          };
        });

        const plan = await this.availabilityService.validateAndResolveBookingPlanInTx(
          tx,
          {
            organizationId: ctx.organizationId,
            branchId: appt.branchId,
            customerId: appt.customerId,
            appointmentDateStr: dto.newDate,
            startTimeStr: dto.newStartTime,
            channel: isPortal ? 'online_portal' : 'staff_desk',
            services: planInputs,
            excludeAppointmentId: appt.id,
            allowAlternativeSuggestionOnConflict: true,
          },
        );

        const previousDate = appt.appointmentDate;
        const previousStartTime = appt.startTime;
        const previousEndTime = appt.endTime;

        // Clear existing active resource bookings for this appointment before inserting new ones
        await tx.sms_appointmentResourceBookings.deleteMany({
          where: {
            appointmentServiceId: {
              in: appt.appointmentServices.map((l) => l.id),
            },
          },
        });

        // Update each service line item preserving original price snapshots when service/addons unchanged
        for (let i = 0; i < appt.appointmentServices.length; i++) {
          const existingLine = appt.appointmentServices[i];
          const newLinePlan = plan.lines[i];

          await tx.sms_appointmentServices.update({
            where: { id: existingLine.id },
            data: {
              staffId: newLinePlan.staffId,
              scheduledStartTime: newLinePlan.scheduledStartTime,
              scheduledEndTime: newLinePlan.scheduledEndTime,
              durationMinutesSnapshot: newLinePlan.durationMinutesSnapshot,
            },
          });

          if (newLinePlan.resources.length > 0) {
            await tx.sms_appointmentResourceBookings.createMany({
              data: newLinePlan.resources.map((r) => ({
                organizationId: ctx.organizationId,
                branchId: appt.branchId,
                appointmentServiceId: existingLine.id,
                resourceId: r.resourceId,
                startTime: newLinePlan.scheduledStartTime,
                endTime: newLinePlan.scheduledEndTime,
                isActiveBooking: true,
                isReleased: false,
                needsReassignment: false,
              })),
            });
          }
        }

        await tx.sms_appointments.update({
          where: { id: appt.id },
          data: {
            appointmentDate: plan.appointmentDate,
            startTime: plan.overallStartTime,
            endTime: plan.overallEndTime,
            needsResourceReassignment: false,
          },
        });

        await tx.sms_appointmentRescheduleLogs.create({
          data: {
            organizationId: ctx.organizationId,
            appointmentId: appt.id,
            previousDate,
            previousStartTime,
            previousEndTime,
            newDate: plan.appointmentDate,
            newStartTime: plan.overallStartTime,
            newEndTime: plan.overallEndTime,
            rescheduledById: isPortal ? null : ctx.userId,
            cutoffOverridden,
            reason: dto.reason?.trim() || null,
            rescheduledAt: now,
          },
        });

        await AppointmentAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          isPortal ? null : ctx.userId,
          'APPOINTMENT_RESCHEDULED',
          {
            date: formatDate(previousDate),
            startTime: previousStartTime,
            endTime: previousEndTime,
          },
          {
            date: plan.appointmentDateStr,
            startTime: plan.overallStartTime,
            endTime: plan.overallEndTime,
            cutoffOverridden,
            reason: dto.reason?.trim() || null,
          },
          options?.ipAddress,
        );

        return {
          appointmentCode: appt.appointmentCode,
          branchId: appt.branchId,
          branchName: appt.branch.name,
          customerEmail: appt.customer.email,
          customerName: appt.customer.fullName,
          newDate: plan.appointmentDateStr,
          newStartLocal: plan.overallStartLocal,
        };
      },
    );

    await this.notificationService.dispatch({
      organizationId: ctx.organizationId,
      branchId: outcome.branchId,
      appointmentId,
      appointmentCode: outcome.appointmentCode,
      eventType: 'APPOINTMENT_RESCHEDULED',
      recipientEmail: outcome.customerEmail,
      recipientName: outcome.customerName,
      subject: `Appointment Rescheduled — ${outcome.appointmentCode}`,
      message: `Your appointment ${outcome.appointmentCode} at ${outcome.branchName} has been moved to ${outcome.newDate} at ${outcome.newStartLocal}.`,
    });

    return this.appointmentsService.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Task 18.7: Cancel appointment with mandatory reason, policy fee calculation, waiver, and resource release.
   */
  async cancelAppointment(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    dto: CancelAppointmentDto,
    options?: { isPortal?: boolean; ipAddress?: string },
  ) {
    const isPortal =
      Boolean(options?.isPortal) || AppointmentAccessHelper.isStrictCustomerOnly(ctx);

    if (dto.waiveFee && !this.canWaiveFees(ctx)) {
      throw new ForbiddenException({
        code: 'FEE_WAIVER_FORBIDDEN',
        message: 'You do not have permission to waive cancellation fees.',
      });
    }

    const result = await this.appointmentsService.runInRetryableTransaction(
      async (tx) => {
        const appt = await tx.sms_appointments.findFirst({
          where: { id: appointmentId, organizationId: ctx.organizationId },
          include: {
            customer: { select: { id: true, fullName: true, email: true } },
            branch: { select: { id: true, name: true } },
            appointmentServices: { select: { staffId: true } },
            cancellation: { select: { id: true } },
          },
        });

        if (!appt) {
          throw new NotFoundException('Appointment not found in this organization.');
        }

        this.assertCanMutateAppointment(ctx, appt, true);

        if (appt.status === sms_appointments_status.completed) {
          throw new BadRequestException({
            code: 'CANNOT_CANCEL_COMPLETED',
            message: 'Completed appointments cannot be cancelled because services were already delivered.',
          });
        }

        if (
          appt.status === sms_appointments_status.cancelled ||
          appt.status === sms_appointments_status.no_show ||
          appt.cancellation
        ) {
          throw new BadRequestException({
            code: 'ALREADY_CANCELLED_OR_NO_SHOW',
            message: `Appointment ${appt.appointmentCode} is already ${appt.status}.`,
          });
        }

        const branchSettings = await tx.sms_branchSettings.findUnique({
          where: { branchId: appt.branchId },
          select: {
            cancellationCutoffMinutes: true,
            cancellationFeeAmount: true,
          },
        });

        const now = new Date();
        const minutesUntilStart = (appt.startTime.getTime() - now.getTime()) / 60000;
        const cutoffMins = branchSettings?.cancellationCutoffMinutes ?? 120;
        const configuredFee =
          branchSettings?.cancellationFeeAmount !== null &&
          branchSettings?.cancellationFeeAmount !== undefined
            ? Number(branchSettings.cancellationFeeAmount)
            : 0;

        // Fee applies only for customer-driven late cancellations (or when cancellationCutoffMinutes === 0 & fee configured)
        const customerFaultReason =
          dto.cancellationReason === sms_appointmentCancellations_reason.customer_request ||
          dto.cancellationReason === sms_appointmentCancellations_reason.other;
        const applicableFee =
          customerFaultReason &&
          configuredFee > 0 &&
          (minutesUntilStart < cutoffMins || cutoffMins === 0)
            ? configuredFee
            : 0;

        const feeWaived = applicableFee > 0 && Boolean(dto.waiveFee);
        const feeOutstanding =
          applicableFee > 0 && !feeWaived && dto.hasValidPaymentMethod === false;

        await tx.sms_appointments.update({
          where: { id: appt.id },
          data: {
            status: sms_appointments_status.cancelled,
            needsResourceReassignment: false,
            outstandingFeeAmount:
              applicableFee > 0 && !feeWaived
                ? new Prisma.Decimal(applicableFee.toFixed(2))
                : null,
          },
        });

        await tx.sms_appointmentServices.updateMany({
          where: { appointmentId: appt.id },
          data: { isActiveBooking: false },
        });

        await tx.sms_appointmentResourceBookings.updateMany({
          where: { appointmentService: { appointmentId: appt.id } },
          data: {
            isActiveBooking: false,
            isReleased: true,
            needsReassignment: false,
          },
        });

        await tx.sms_appointmentCancellations.create({
          data: {
            organizationId: ctx.organizationId,
            appointmentId: appt.id,
            cancelledById: isPortal ? null : ctx.userId,
            cancellationReason: dto.cancellationReason,
            cancellationNotes: dto.cancellationNotes?.trim() || null,
            isNoShow: false,
            cancellationFeeAmount:
              applicableFee > 0
                ? new Prisma.Decimal(applicableFee.toFixed(2))
                : null,
            feeOutstanding,
            feeWaived,
            feeWaivedById: feeWaived ? ctx.userId : null,
            feeWaiveReason: feeWaived
              ? dto.feeWaiveReason?.trim() || 'Waived by authorized staff'
              : null,
            cancelledAt: now,
          },
        });

        await tx.sms_appointmentStatusLogs.create({
          data: {
            organizationId: ctx.organizationId,
            appointmentId: appt.id,
            fromStatus: appt.status,
            toStatus: sms_appointments_status.cancelled,
            changedById: isPortal ? null : ctx.userId,
            note: dto.cancellationNotes?.trim() || `Cancelled (${dto.cancellationReason})`,
            changedAt: now,
          },
        });

        if (this.crmIngestion) {
          const currency = await this.resolveOrgCurrency(tx, ctx.organizationId);
          await this.crmIngestion.recordEventInTx(tx, {
            organizationId: ctx.organizationId,
            customerId: appt.customerId,
            branchId: appt.branchId,
            eventType: sms_customerTimelineEvents_eventType.appointment_cancelled,
            eventCategory: sms_customerTimelineEvents_category.bookings,
            sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
            isPortalEligible: true,
            eventSourceModule: 'appointments',
            sourceRecordId: appt.id,
            idempotencyKey: `appt:cancelled:${appt.id}`,
            eventSummary: `Appointment ${appt.appointmentCode} cancelled (${dto.cancellationReason.replace('_', ' ')})`,
            eventAmount: applicableFee > 0 && !feeWaived ? applicableFee : null,
            currencyCode: applicableFee > 0 && !feeWaived ? currency.currencyCode : null,
            currencyDecimalPlaces:
              applicableFee > 0 && !feeWaived ? currency.currencyDecimalPlaces : null,
            metadata: {
              appointmentCode: appt.appointmentCode,
              cancellationReason: dto.cancellationReason,
              feeAmount: applicableFee,
              feeWaived,
              feeOutstanding,
            },
            occurredAt: now,
            actorUserId: isPortal ? null : ctx.userId,
            metricsDelta: {
              currencyCode: currency.currencyCode,
              currencyDecimalPlaces: currency.currencyDecimalPlaces,
              cancelledApptDelta: 1,
            },
          });
        }

        await AppointmentAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          isPortal ? null : ctx.userId,
          'APPOINTMENT_CANCELLED',
          { status: appt.status },
          {
            status: sms_appointments_status.cancelled,
            cancellationReason: dto.cancellationReason,
            applicableFee,
            feeWaived,
            feeOutstanding,
          },
          options?.ipAddress,
        );

        return {
          appointmentCode: appt.appointmentCode,
          branchId: appt.branchId,
          branchName: appt.branch.name,
          customerEmail: appt.customer.email,
          customerName: appt.customer.fullName,
        };
      },
    );

    await this.notificationService.dispatch({
      organizationId: ctx.organizationId,
      branchId: result.branchId,
      appointmentId,
      appointmentCode: result.appointmentCode,
      eventType: 'APPOINTMENT_CANCELLED',
      recipientEmail: result.customerEmail,
      recipientName: result.customerName,
      subject: `Appointment Cancelled — ${result.appointmentCode}`,
      message: `Your appointment ${result.appointmentCode} at ${result.branchName} has been cancelled.`,
    });

    return this.appointmentsService.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Task 18.7: Manual no-show marking by authorized staff.
   */
  async markNoShow(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    dto: MarkNoShowDto,
    ipAddress?: string,
  ) {
    if (AppointmentAccessHelper.isStrictCustomerOnly(ctx)) {
      throw new ForbiddenException('Customers cannot mark appointments as no-show.');
    }

    if (dto.waiveFee && !this.canWaiveFees(ctx)) {
      throw new ForbiddenException({
        code: 'FEE_WAIVER_FORBIDDEN',
        message: 'You do not have permission to waive no-show fees.',
      });
    }

    const result = await this.appointmentsService.runInRetryableTransaction(
      async (tx) => {
        const appt = await tx.sms_appointments.findFirst({
          where: { id: appointmentId, organizationId: ctx.organizationId },
          include: {
            customer: { select: { id: true, fullName: true, email: true } },
            branch: { select: { id: true, name: true } },
            appointmentServices: { select: { staffId: true } },
          },
        });

        if (!appt) {
          throw new NotFoundException('Appointment not found in this organization.');
        }

        this.assertCanMutateAppointment(ctx, appt, false);

        const now = new Date();
        if (now < appt.startTime) {
          throw new BadRequestException({
            code: 'NO_SHOW_BEFORE_SCHEDULED_START',
            message: 'An appointment cannot be marked as No-Show before its scheduled start time.',
          });
        }

        const outcome = await this.executeNoShowInTx(tx, {
          organizationId: ctx.organizationId,
          appointmentId: appt.id,
          actorUserId: ctx.userId,
          notes: dto.notes?.trim() || 'Marked no-show by staff',
          waiveFee: Boolean(dto.waiveFee),
          feeWaiveReason: dto.feeWaiveReason,
          hasValidPaymentMethod: dto.hasValidPaymentMethod ?? true,
          ipAddress,
        });

        return {
          ...outcome,
          branchId: appt.branchId,
          branchName: appt.branch.name,
          customerEmail: appt.customer.email,
          customerName: appt.customer.fullName,
        };
      },
    );

    await this.notificationService.dispatch({
      organizationId: ctx.organizationId,
      branchId: result.branchId,
      appointmentId,
      appointmentCode: result.appointmentCode,
      eventType: 'APPOINTMENT_NO_SHOW',
      recipientEmail: result.customerEmail,
      recipientName: result.customerName,
      subject: `Missed Appointment (No-Show) — ${result.appointmentCode}`,
      message: `Appointment ${result.appointmentCode} at ${result.branchName} was marked as a no-show.`,
    });

    return this.appointmentsService.getAppointmentById(ctx, appointmentId);
  }

  /**
   * Shared idempotent transactional No-Show executor used by both manual staff marking
   * and the automated per-appointment grace-period scheduler.
   */
  async executeNoShowInTx(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      appointmentId: string;
      actorUserId: string | null; // null = system automated no-show
      notes?: string;
      waiveFee?: boolean;
      feeWaiveReason?: string;
      hasValidPaymentMethod?: boolean;
      ipAddress?: string;
    },
  ): Promise<{ processed: boolean; appointmentCode: string }> {
    // Row lock appointment to guarantee idempotency under concurrent manual/cron runs
    const locked = await tx.$queryRaw<
      Array<{
        id: string;
        appointmentCode: string;
        branchId: string;
        customerId: string;
        status: sms_appointments_status;
      }>
    >`
      SELECT "id", "appointmentCode", "branchId", "customerId", "status"
      FROM "sms_appointments"
      WHERE "id" = ${params.appointmentId}::uuid
        AND "organizationId" = ${params.organizationId}::uuid
      FOR UPDATE
    `;

    if (locked.length === 0) {
      throw new NotFoundException('Appointment not found.');
    }
    const appt = locked[0];

    if (
      appt.status !== sms_appointments_status.pending &&
      appt.status !== sms_appointments_status.confirmed
    ) {
      if (params.actorUserId === null) {
        // Automated scheduler safely skips already-transitioned appointments
        return { processed: false, appointmentCode: appt.appointmentCode };
      }
      throw new BadRequestException({
        code: 'INVALID_NO_SHOW_STATUS',
        message: `Appointment ${appt.appointmentCode} is currently "${appt.status}" and cannot be marked No-Show.`,
      });
    }

    const existingCancel = await tx.sms_appointmentCancellations.findUnique({
      where: { appointmentId: appt.id },
      select: { id: true },
    });
    if (existingCancel) {
      return { processed: false, appointmentCode: appt.appointmentCode };
    }

    const branchSettings = await tx.sms_branchSettings.findUnique({
      where: { branchId: appt.branchId },
      select: { noShowFeeAmount: true },
    });

    const configuredFee =
      branchSettings?.noShowFeeAmount !== null &&
      branchSettings?.noShowFeeAmount !== undefined
        ? Number(branchSettings.noShowFeeAmount)
        : 0;

    const feeWaived = configuredFee > 0 && Boolean(params.waiveFee);
    const feeOutstanding =
      configuredFee > 0 && !feeWaived && params.hasValidPaymentMethod === false;
    const now = new Date();

    await tx.sms_appointments.update({
      where: { id: appt.id },
      data: {
        status: sms_appointments_status.no_show,
        needsResourceReassignment: false,
        outstandingFeeAmount:
          configuredFee > 0 && !feeWaived
            ? new Prisma.Decimal(configuredFee.toFixed(2))
            : null,
      },
    });

    await tx.sms_appointmentServices.updateMany({
      where: { appointmentId: appt.id },
      data: { isActiveBooking: false },
    });

    await tx.sms_appointmentResourceBookings.updateMany({
      where: { appointmentService: { appointmentId: appt.id } },
      data: {
        isActiveBooking: false,
        isReleased: true,
        needsReassignment: false,
      },
    });

    await tx.sms_appointmentCancellations.create({
      data: {
        organizationId: params.organizationId,
        appointmentId: appt.id,
        cancelledById: params.actorUserId,
        cancellationReason: sms_appointmentCancellations_reason.no_show,
        cancellationNotes:
          params.notes?.trim() ||
          (params.actorUserId === null
            ? 'Automatically marked no-show after grace period expired'
            : 'Marked no-show by staff'),
        isNoShow: true,
        cancellationFeeAmount:
          configuredFee > 0
            ? new Prisma.Decimal(configuredFee.toFixed(2))
            : null,
        feeOutstanding,
        feeWaived,
        feeWaivedById: feeWaived ? params.actorUserId : null,
        feeWaiveReason: feeWaived
          ? params.feeWaiveReason?.trim() || 'Waived by authorized staff'
          : null,
        cancelledAt: now,
      },
    });

    await tx.sms_appointmentStatusLogs.create({
      data: {
        organizationId: params.organizationId,
        appointmentId: appt.id,
        fromStatus: appt.status,
        toStatus: sms_appointments_status.no_show,
        changedById: params.actorUserId,
        note:
          params.notes?.trim() ||
          (params.actorUserId === null
            ? 'Auto no-show after configured grace period'
            : 'Marked no-show by staff'),
        changedAt: now,
      },
    });

    if (this.crmIngestion) {
      const currency = await this.resolveOrgCurrency(tx, params.organizationId);
      await this.crmIngestion.recordEventInTx(tx, {
        organizationId: params.organizationId,
        customerId: appt.customerId,
        branchId: appt.branchId,
        eventType: sms_customerTimelineEvents_eventType.appointment_no_show,
        eventCategory: sms_customerTimelineEvents_category.bookings,
        sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
        isPortalEligible: true,
        eventSourceModule: 'appointments',
        sourceRecordId: appt.id,
        idempotencyKey: `appt:no_show:${appt.id}`,
        eventSummary: `Appointment ${appt.appointmentCode} marked No-Show`,
        eventAmount: configuredFee > 0 && !feeWaived ? configuredFee : null,
        currencyCode:
          configuredFee > 0 && !feeWaived ? currency.currencyCode : null,
        currencyDecimalPlaces:
          configuredFee > 0 && !feeWaived ? currency.currencyDecimalPlaces : null,
        metadata: {
          appointmentCode: appt.appointmentCode,
          feeAmount: configuredFee,
          feeWaived,
          feeOutstanding,
          automated: params.actorUserId === null,
        },
        occurredAt: now,
        actorUserId: params.actorUserId,
        metricsDelta: {
          currencyCode: currency.currencyCode,
          currencyDecimalPlaces: currency.currencyDecimalPlaces,
          noShowApptDelta: 1,
        },
      });
    }

    await AppointmentAccessHelper.recordAuditLog(
      tx,
      params.organizationId,
      params.actorUserId,
      'APPOINTMENT_NO_SHOW',
      { status: appt.status },
      {
        status: sms_appointments_status.no_show,
        automated: params.actorUserId === null,
        feeAmount: configuredFee,
        feeWaived,
        feeOutstanding,
      },
      params.ipAddress,
    );

    return { processed: true, appointmentCode: appt.appointmentCode };
  }

  /**
   * Task 18.7: Post-hoc fee waiver by authorized staff with waiver actor & reason tracking.
   */
  async waiveFee(
    ctx: AppointmentRoleContext,
    appointmentId: string,
    dto: WaiveAppointmentFeeDto,
    ipAddress?: string,
  ) {
    if (!this.canWaiveFees(ctx)) {
      throw new ForbiddenException({
        code: 'FEE_WAIVER_FORBIDDEN',
        message: 'You do not have permission to waive cancellation or no-show fees.',
      });
    }

    await this.appointmentsService.runInRetryableTransaction(async (tx) => {
      const appt = await tx.sms_appointments.findFirst({
        where: { id: appointmentId, organizationId: ctx.organizationId },
        include: { cancellation: true },
      });

      if (!appt || !appt.cancellation) {
        throw new NotFoundException(
          'Cancellation or no-show record not found for this appointment.',
        );
      }

      AppointmentAccessHelper.assertBranchAccess(ctx, appt.branchId);

      const feeAmt = appt.cancellation.cancellationFeeAmount
        ? Number(appt.cancellation.cancellationFeeAmount)
        : 0;
      if (feeAmt <= 0) {
        throw new BadRequestException({
          code: 'NO_FEE_TO_WAIVE',
          message: 'No cancellation or no-show fee was applied to this appointment.',
        });
      }

      if (appt.cancellation.feeWaived) {
        throw new BadRequestException({
          code: 'FEE_ALREADY_WAIVED',
          message: 'This appointment fee has already been waived.',
        });
      }

      await tx.sms_appointmentCancellations.update({
        where: { id: appt.cancellation.id },
        data: {
          feeWaived: true,
          feeWaivedById: ctx.userId,
          feeWaiveReason: dto.reason.trim(),
          feeOutstanding: false,
        },
      });

      await tx.sms_appointments.update({
        where: { id: appt.id },
        data: { outstandingFeeAmount: null },
      });

      await AppointmentAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'APPOINTMENT_FEE_WAIVED',
        { feeAmount: feeAmt, feeWaived: false },
        { feeAmount: feeAmt, feeWaived: true, reason: dto.reason.trim() },
        ipAddress,
      );
    });

    return this.appointmentsService.getAppointmentById(ctx, appointmentId);
  }
}
