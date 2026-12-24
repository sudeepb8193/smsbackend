import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { formatDate, timeToMinutes } from '../../staff-scheduling/utils/time-range.util';
import { utcToLocalComponents } from '../../appointments/utils/appointment-timezone.util';

export interface ResourceAppointmentConflict {
  appointmentId: string;
  appointmentCode?: string;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  status: string;
  customerName?: string | null;
  serviceName?: string | null;
}

export interface MaintenanceFlaggedAppointment {
  appointmentId: string;
  appointmentCode: string;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  resourceBookingId: string;
}

/**
 * Clean integration boundary for Module 18 (Appointment Management).
 * Queries `sms_appointmentResourceBookings` joined through `sms_appointmentServices` -> `sms_appointments`.
 */
@Injectable()
export class AppointmentConflictAdapter {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveOrgTimezone(organizationId: string): Promise<string> {
    if (!this.prisma.sms_organizationSettings) return 'Asia/Kolkata';
    const settings = await this.prisma.sms_organizationSettings.findUnique({
      where: { organizationId },
      select: { timezone: true },
    });
    return settings?.timezone || 'Asia/Kolkata';
  }

  /**
   * Finds active future or date-scoped resource bookings overlapping a block window or future date.
   */
  async findConflictingAppointmentsForResource(params: {
    organizationId: string;
    branchId: string;
    resourceId: string;
    date?: Date;
    startTimeMin?: number;
    endTimeMin?: number;
    futureOnly?: boolean;
  }): Promise<ResourceAppointmentConflict[]> {
    if (!this.prisma.sms_appointmentResourceBookings) {
      return [];
    }

    const timezone = await this.resolveOrgTimezone(params.organizationId);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    const rows = await this.prisma.sms_appointmentResourceBookings.findMany({
      where: {
        organizationId: params.organizationId,
        branchId: params.branchId,
        resourceId: params.resourceId,
        isActiveBooking: true,
        isReleased: false,
        appointmentService: {
          isActiveBooking: true,
          appointment: {
            status: { in: ['pending', 'confirmed', 'checked_in', 'in_progress'] },
            ...(params.futureOnly
              ? { appointmentDate: { gte: today } }
              : params.date
              ? { appointmentDate: params.date }
              : {}),
          },
        },
      },
      select: {
        startTime: true,
        endTime: true,
        appointmentService: {
          select: {
            service: { select: { name: true } },
            appointment: {
              select: {
                id: true,
                appointmentCode: true,
                appointmentDate: true,
                status: true,
                customer: { select: { fullName: true } },
              },
            },
          },
        },
      },
    });

    const conflicts: ResourceAppointmentConflict[] = [];
    for (const row of rows) {
      const startLocal = utcToLocalComponents(row.startTime, timezone);
      const endLocal = utcToLocalComponents(row.endTime, timezone);
      const apptStartMin = timeToMinutes(startLocal.timeStr);
      const apptEndMin = timeToMinutes(endLocal.timeStr);

      if (
        params.startTimeMin !== undefined &&
        params.endTimeMin !== undefined &&
        !(params.startTimeMin < apptEndMin && params.endTimeMin > apptStartMin)
      ) {
        continue;
      }

      conflicts.push({
        appointmentId: row.appointmentService.appointment.id,
        appointmentCode: row.appointmentService.appointment.appointmentCode,
        appointmentDate: formatDate(row.appointmentService.appointment.appointmentDate),
        startTime: startLocal.timeStr,
        endTime: endLocal.timeStr,
        status: row.appointmentService.appointment.status,
        customerName: row.appointmentService.appointment.customer?.fullName || null,
        serviceName: row.appointmentService.service?.name || null,
      });
    }

    return conflicts;
  }

  /**
   * Returns true if any historical resource booking records reference this physical resource.
   */
  async hasHistoricalBookings(organizationId: string, resourceId: string): Promise<boolean> {
    if (!this.prisma.sms_appointmentResourceBookings) {
      return false;
    }

    const existing = await this.prisma.sms_appointmentResourceBookings.findFirst({
      where: {
        organizationId,
        resourceId,
      },
      select: { id: true },
    });
    return Boolean(existing);
  }

  /**
   * Returns active/confirmed resource booking intervals on a given date for availability calculations.
   */
  async getConfirmedAppointmentsForDate(
    organizationId: string,
    branchId: string,
    date: Date,
    resourceIds?: string[],
  ): Promise<Array<{ resourceId: string; startMin: number; endMin: number; appointmentId: string }>> {
    if (!this.prisma.sms_appointmentResourceBookings) {
      return [];
    }

    const timezone = await this.resolveOrgTimezone(organizationId);

    const rows = await this.prisma.sms_appointmentResourceBookings.findMany({
      where: {
        organizationId,
        branchId,
        isActiveBooking: true,
        isReleased: false,
        ...(resourceIds && resourceIds.length > 0
          ? { resourceId: { in: resourceIds } }
          : {}),
        appointmentService: {
          isActiveBooking: true,
          appointment: {
            appointmentDate: date,
            status: { in: ['pending', 'confirmed', 'checked_in', 'in_progress'] },
          },
        },
      },
      select: {
        resourceId: true,
        startTime: true,
        endTime: true,
        appointmentService: {
          select: {
            appointmentId: true,
          },
        },
      },
    });

    return rows.map((row) => {
      const startLocal = utcToLocalComponents(row.startTime, timezone);
      const endLocal = utcToLocalComponents(row.endTime, timezone);
      return {
        resourceId: row.resourceId,
        startMin: timeToMinutes(startLocal.timeStr),
        endMin: timeToMinutes(endLocal.timeStr),
        appointmentId: row.appointmentService.appointmentId,
      };
    });
  }

  /**
   * Task 18.4: Flags active future appointments referencing a resource that just entered Under Maintenance
   * so Branch Managers can reassign them rather than silently leaving unusable reservations.
   */
  async flagAffectedBookingsForMaintenanceInTx(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      branchId: string;
      resourceId: string;
    },
  ): Promise<MaintenanceFlaggedAppointment[]> {
    if (!tx.sms_appointmentResourceBookings) {
      return [];
    }

    const now = new Date();
    const timezone = await this.resolveOrgTimezone(params.organizationId);

    const affectedBookings = await tx.sms_appointmentResourceBookings.findMany({
      where: {
        organizationId: params.organizationId,
        branchId: params.branchId,
        resourceId: params.resourceId,
        isActiveBooking: true,
        isReleased: false,
        endTime: { gt: now },
        appointmentService: {
          isActiveBooking: true,
          appointment: {
            status: { in: ['pending', 'confirmed', 'checked_in', 'in_progress'] },
          },
        },
      },
      select: {
        id: true,
        startTime: true,
        endTime: true,
        appointmentService: {
          select: {
            appointment: {
              select: {
                id: true,
                appointmentCode: true,
                appointmentDate: true,
              },
            },
          },
        },
      },
    });

    if (affectedBookings.length === 0) {
      return [];
    }

    const bookingIds = affectedBookings.map((b) => b.id);
    const appointmentIds = Array.from(
      new Set(affectedBookings.map((b) => b.appointmentService.appointment.id)),
    );

    await Promise.all([
      tx.sms_appointmentResourceBookings.updateMany({
        where: { id: { in: bookingIds } },
        data: { needsReassignment: true },
      }),
      tx.sms_appointments.updateMany({
        where: { id: { in: appointmentIds } },
        data: { needsResourceReassignment: true },
      }),
    ]);

    return affectedBookings.map((b) => ({
      appointmentId: b.appointmentService.appointment.id,
      appointmentCode: b.appointmentService.appointment.appointmentCode,
      appointmentDate: formatDate(b.appointmentService.appointment.appointmentDate),
      startTime: utcToLocalComponents(b.startTime, timezone).timeStr,
      endTime: utcToLocalComponents(b.endTime, timezone).timeStr,
      resourceBookingId: b.id,
    }));
  }
}
