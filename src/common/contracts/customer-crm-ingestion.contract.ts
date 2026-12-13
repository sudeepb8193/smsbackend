import type {
  Prisma,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
} from '@prisma/client';

export const CUSTOMER_CRM_INGESTION_SERVICE = Symbol('CUSTOMER_CRM_INGESTION_SERVICE');
export const CUSTOMER_CRM_MERGE_PARTICIPANT = Symbol('CUSTOMER_CRM_MERGE_PARTICIPANT');
export const BOOKING_FREQUENCY_PROVIDER = Symbol('BOOKING_FREQUENCY_PROVIDER');
export const SEGMENT_USAGE_CHECKER = Symbol('SEGMENT_USAGE_CHECKER');

export interface CrmMetricsDelta {
  currencyCode: string;
  currencyDecimalPlaces: 0 | 2;
  grossSpendDeltaMinor?: bigint;
  refundedDeltaMinor?: bigint;
  netSpendDeltaMinor?: bigint;
  settledTxCountDelta?: number;
  activePaidTxCountDelta?: number;
  completedApptDelta?: number;
  cancelledApptDelta?: number;
  noShowApptDelta?: number;
  visitDelta?: number;
  visitDate?: Date | null;
}

export interface RecordCrmEventInput {
  organizationId: string;
  customerId: string;
  branchId?: string | null;
  eventType: sms_customerTimelineEvents_eventType;
  eventCategory: sms_customerTimelineEvents_category;
  sensitivityTier?: sms_customerTimelineEvents_sensitivityTier;
  isPortalEligible?: boolean;
  eventSourceModule: string;
  sourceRecordId?: string | null;
  idempotencyKey: string;
  eventSummary: string;
  eventAmount?: number | string | Prisma.Decimal | null;
  currencyCode?: string | null;
  currencyDecimalPlaces?: number | null;
  metadata?: Prisma.InputJsonValue | null;
  occurredAt: Date;
  actorUserId?: string | null;
  isVoided?: boolean;
  voidedAt?: Date | null;
  voidReason?: string | null;
  metricsDelta?: CrmMetricsDelta;
}

export interface VoidCrmSourceEventInput {
  organizationId: string;
  eventSourceModule: string;
  sourceRecordId: string;
  eventType?: sms_customerTimelineEvents_eventType;
  voidedAt: Date;
  voidReason: string;
  actorUserId?: string | null;
}

export interface ICustomerCrmIngestionService {
  recordEventInTx(
    tx: Prisma.TransactionClient,
    input: RecordCrmEventInput,
  ): Promise<{ inserted: boolean; id?: string }>;

  markSourceEventVoidedInTx(
    tx: Prisma.TransactionClient,
    input: VoidCrmSourceEventInput,
  ): Promise<{ updatedCount: number }>;
}

export interface ICustomerMergeParticipant {
  onCustomerMergeInTx(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      survivingCustomerId: string;
      mergedCustomerId: string;
      mergedById: string | null;
      mergedAt: Date;
      mergeLogId: string;
    },
  ): Promise<void>;
}

export interface BookingFrequencyCandidate {
  favoriteType: 'service' | 'staff';
  targetId: string;
  bookingFrequencyCount: number;
}

export interface IBookingFrequencyProvider {
  getRepeatCandidates(
    organizationId: string,
    customerId: string,
    threshold: number,
    lookbackDays: number,
  ): Promise<BookingFrequencyCandidate[]>;
}

export interface ISegmentUsageChecker {
  isSegmentUsedByActiveCampaign(
    organizationId: string,
    segmentId: string,
  ): Promise<boolean>;
}
