import { Injectable } from '@nestjs/common';
import { sms_appointments_status } from '@prisma/client';
import {
  BookingFrequencyCandidate,
  IBookingFrequencyProvider,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { PrismaService } from '../../../database/prisma.service';

/**
 * Live Module 18 implementation of IBookingFrequencyProvider for Module 16 Customer CRM.
 * Identifies frequently booked services and stylists within the configured lookback window.
 */
@Injectable()
export class AppointmentBookingFrequencyProvider implements IBookingFrequencyProvider {
  constructor(private readonly prisma: PrismaService) {}

  async getRepeatCandidates(
    organizationId: string,
    customerId: string,
    threshold: number,
    lookbackDays: number,
  ): Promise<BookingFrequencyCandidate[]> {
    const sinceDate = new Date(Date.now() - lookbackDays * 86400000);

    const lines = await this.prisma.sms_appointmentServices.findMany({
      where: {
        organizationId,
        appointment: {
          customerId,
          status: {
            in: [
              sms_appointments_status.confirmed,
              sms_appointments_status.checked_in,
              sms_appointments_status.in_progress,
              sms_appointments_status.completed,
            ],
          },
          appointmentDate: { gte: sinceDate },
        },
      },
      select: {
        serviceId: true,
        staffId: true,
      },
    });

    const serviceCounts = new Map<string, number>();
    const staffCounts = new Map<string, number>();

    for (const line of lines) {
      serviceCounts.set(line.serviceId, (serviceCounts.get(line.serviceId) || 0) + 1);
      if (line.staffId) {
        staffCounts.set(line.staffId, (staffCounts.get(line.staffId) || 0) + 1);
      }
    }

    const candidates: BookingFrequencyCandidate[] = [];
    for (const [serviceId, count] of serviceCounts.entries()) {
      if (count >= threshold) {
        candidates.push({
          favoriteType: 'service',
          targetId: serviceId,
          bookingFrequencyCount: count,
        });
      }
    }
    for (const [staffId, count] of staffCounts.entries()) {
      if (count >= threshold) {
        candidates.push({
          favoriteType: 'staff',
          targetId: staffId,
          bookingFrequencyCount: count,
        });
      }
    }

    return candidates.sort((a, b) => b.bookingFrequencyCount - a.bookingFrequencyCount);
  }
}
