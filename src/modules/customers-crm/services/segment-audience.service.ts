import { Injectable, NotFoundException } from '@nestjs/common';
import { sms_customers_status } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';

/**
 * Module 41 Marketing Campaign Audience Resolution Contract.
 * Never trusts stale segment snapshots alone: filters strictly by live marketingOptIn = true,
 * active status, unmerged, and non-deleted at resolution/send time.
 */
@Injectable()
export class SegmentAudienceService {
  constructor(private readonly prisma: PrismaService) {}

  async resolveMarketableAudience(organizationId: string, segmentId: string) {
    const segment = await this.prisma.sms_customerSegments.findFirst({
      where: { id: segmentId, organizationId, deletedAt: null },
      select: { id: true, name: true, computedSize: true },
    });
    if (!segment) {
      throw new NotFoundException('Customer segment not found.');
    }

    const recipients = await this.prisma.sms_customerSegmentMemberships.findMany({
      where: {
        organizationId,
        segmentId,
        customer: {
          deletedAt: null,
          mergesAsMerged: null,
          status: sms_customers_status.active,
          customerPreferences: { marketingOptIn: true },
        },
      },
      select: {
        customer: {
          select: {
            id: true,
            customerCode: true,
            fullName: true,
            email: true,
            phoneCountryCode: true,
            phoneNumber: true,
            customerPreferences: {
              select: {
                preferredCommunicationChannel: true,
                languagePreference: true,
                marketingOptIn: true,
              },
            },
          },
        },
      },
    });

    return {
      segmentId: segment.id,
      segmentName: segment.name,
      totalSegmentSize: segment.computedSize,
      marketableRecipientCount: recipients.length,
      recipients: recipients.map((r) => r.customer),
    };
  }
}
