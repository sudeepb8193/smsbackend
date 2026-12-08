import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { formatDate, formatTime, timeToMinutes } from '../../staff-scheduling/utils/time-range.util';

export interface ResourceAppointmentConflict {
  appointmentId: string;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  status: string;
  customerName?: string | null;
  serviceName?: string | null;
}

/**
 * Clean integration boundary for Module 18 (Appointment Management).
 * Safely checks `sms_appointments` when present in the schema/database and allows
 * deterministic testing via dependency injection before Module 18 is rolled out.
 */
@Injectable()
export class AppointmentConflictAdapter {
  constructor(private readonly prisma: PrismaService) {}

  private getAppointmentsDelegate(): any {
    return (this.prisma as any).sms_appointments || null;
  }

  /**
   * Finds confirmed/scheduled/in_progress appointments overlapping a block window or future date.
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
    const delegate = this.getAppointmentsDelegate();
    if (!delegate) {
      return [];
    }

    try {
      const where: any = {
        organizationId: params.organizationId,
        branchId: params.branchId,
        status: { in: ['scheduled', 'confirmed', 'in_progress', 'SCHEDULED', 'CONFIRMED', 'IN_PROGRESS'] },
        OR: [
          { resourceId: params.resourceId },
          {
            appointmentResources: {
              some: { resourceId: params.resourceId },
            },
          },
        ],
      };

      if (params.futureOnly) {
        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);
        where.appointmentDate = { gte: today };
      } else if (params.date) {
        where.appointmentDate = params.date;
      }

      const rows: any[] = await delegate.findMany({
        where,
        include: {
          customer: { select: { fullName: true } },
          service: { select: { name: true } },
        },
      });

      const conflicts: ResourceAppointmentConflict[] = [];
      for (const appt of rows) {
        const apptStartStr = formatTime(appt.startTime) || '00:00';
        const apptEndStr = formatTime(appt.endTime) || '23:59';
        const apptStartMin = timeToMinutes(apptStartStr);
        const apptEndMin = timeToMinutes(apptEndStr);

        if (
          params.startTimeMin !== undefined &&
          params.endTimeMin !== undefined &&
          !(params.startTimeMin < apptEndMin && params.endTimeMin > apptStartMin)
        ) {
          continue;
        }

        conflicts.push({
          appointmentId: appt.id,
          appointmentDate: formatDate(appt.appointmentDate),
          startTime: apptStartStr,
          endTime: apptEndStr,
          status: appt.status,
          customerName: appt.customer?.fullName || null,
          serviceName: appt.service?.name || null,
        });
      }

      return conflicts;
    } catch {
      return [];
    }
  }

  /**
   * Returns true if any historical appointment records reference this physical resource.
   */
  async hasHistoricalBookings(organizationId: string, resourceId: string): Promise<boolean> {
    const delegate = this.getAppointmentsDelegate();
    if (!delegate) {
      return false;
    }

    try {
      const existing = await delegate.findFirst({
        where: {
          organizationId,
          OR: [
            { resourceId },
            {
              appointmentResources: {
                some: { resourceId },
              },
            },
          ],
        },
        select: { id: true },
      });
      return Boolean(existing);
    } catch {
      return false;
    }
  }

  /**
   * Returns active/confirmed appointment intervals on a given date for availability calculations.
   */
  async getConfirmedAppointmentsForDate(
    organizationId: string,
    branchId: string,
    date: Date,
    resourceIds?: string[],
  ): Promise<Array<{ resourceId: string; startMin: number; endMin: number; appointmentId: string }>> {
    const delegate = this.getAppointmentsDelegate();
    if (!delegate) {
      return [];
    }

    try {
      const where: any = {
        organizationId,
        branchId,
        appointmentDate: date,
        status: { in: ['scheduled', 'confirmed', 'in_progress', 'SCHEDULED', 'CONFIRMED', 'IN_PROGRESS'] },
      };

      if (resourceIds && resourceIds.length > 0) {
        where.OR = [
          { resourceId: { in: resourceIds } },
          { appointmentResources: { some: { resourceId: { in: resourceIds } } } },
        ];
      }

      const rows: any[] = await delegate.findMany({
        where,
        select: {
          id: true,
          resourceId: true,
          startTime: true,
          endTime: true,
          appointmentResources: { select: { resourceId: true } },
        },
      });

      const results: Array<{ resourceId: string; startMin: number; endMin: number; appointmentId: string }> = [];
      for (const row of rows) {
        const startMin = timeToMinutes(formatTime(row.startTime));
        const endMin = timeToMinutes(formatTime(row.endTime));
        if (row.resourceId) {
          results.push({ resourceId: row.resourceId, startMin, endMin, appointmentId: row.id });
        }
        if (Array.isArray(row.appointmentResources)) {
          for (const ar of row.appointmentResources) {
            if (ar.resourceId && ar.resourceId !== row.resourceId) {
              results.push({ resourceId: ar.resourceId, startMin, endMin, appointmentId: row.id });
            }
          }
        }
      }
      return results;
    } catch {
      return [];
    }
  }
}
