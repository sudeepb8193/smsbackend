import { Injectable } from '@nestjs/common';
import {
  BookingFrequencyCandidate,
  IBookingFrequencyProvider,
} from '../../../common/contracts/customer-crm-ingestion.contract';

/**
 * Deferred booking-frequency adapter until Modules 18 (Appointments) and 21 (Service Sessions) are built.
 */
@Injectable()
export class DeferredBookingFrequencyProvider implements IBookingFrequencyProvider {
  async getRepeatCandidates(
    _organizationId: string,
    _customerId: string,
    _threshold: number,
    _lookbackDays: number,
  ): Promise<BookingFrequencyCandidate[]> {
    return [];
  }
}
