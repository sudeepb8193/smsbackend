import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_m12RefundBackfillQuarantine_reviewStatus,
} from '@prisma/client';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';

export class QueryTimelineDto {
  @IsOptional()
  @IsEnum(sms_customerTimelineEvents_category)
  category?: sms_customerTimelineEvents_category;

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 20;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class QueryQuarantineDto {
  @IsOptional()
  @IsEnum(sms_m12RefundBackfillQuarantine_reviewStatus)
  reviewStatus?: sms_m12RefundBackfillQuarantine_reviewStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 10;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class ResolveQuarantineDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999999.99)
  approvedRefundAmount!: number;

  @IsString()
  @IsNotEmpty({ message: 'Resolution audit note is required' })
  @MinLength(5)
  @MaxLength(500)
  resolutionNote!: string;
}

/**
 * TC-18 Strict Customer Portal Event-Type Allowlist (17 customer-safe event types).
 * Explicitly excludes note_added, tag_added, profile_merged, and appointment_no_show.
 */
export const PORTAL_SAFE_EVENT_TYPES: readonly sms_customerTimelineEvents_eventType[] = [
  sms_customerTimelineEvents_eventType.appointment_booked,
  sms_customerTimelineEvents_eventType.appointment_completed,
  sms_customerTimelineEvents_eventType.appointment_cancelled,
  sms_customerTimelineEvents_eventType.service_delivered,
  sms_customerTimelineEvents_eventType.invoice_generated,
  sms_customerTimelineEvents_eventType.payment_received,
  sms_customerTimelineEvents_eventType.refund_issued,
  sms_customerTimelineEvents_eventType.refund_reversed,
  sms_customerTimelineEvents_eventType.package_purchased,
  sms_customerTimelineEvents_eventType.package_redeemed,
  sms_customerTimelineEvents_eventType.package_cancelled,
  sms_customerTimelineEvents_eventType.package_redemption_reversed,
  sms_customerTimelineEvents_eventType.membership_purchased,
  sms_customerTimelineEvents_eventType.loyalty_points_earned,
  sms_customerTimelineEvents_eventType.loyalty_points_redeemed,
  sms_customerTimelineEvents_eventType.review_submitted,
  sms_customerTimelineEvents_eventType.feedback_submitted,
];

const EXPANDABLE_PORTAL_TYPES = new Set<sms_customerTimelineEvents_eventType>([
  sms_customerTimelineEvents_eventType.package_purchased,
  sms_customerTimelineEvents_eventType.package_redeemed,
  sms_customerTimelineEvents_eventType.package_cancelled,
  sms_customerTimelineEvents_eventType.package_redemption_reversed,
  sms_customerTimelineEvents_eventType.refund_issued,
]);

export interface PortalTimelineEventDto {
  id: string;
  eventType: sms_customerTimelineEvents_eventType;
  eventCategory: sms_customerTimelineEvents_category;
  eventSummary: string;
  eventAmount: number | null;
  currencyCode: string | null;
  currencyDecimalPlaces: number | null;
  occurredAt: string;
  isVoided: boolean;
  voidedAt: string | null;
  branch: { id: string; name: string } | null;
  sourceRecordId: string | null;
  canExpand: boolean;
  displayMeta: Record<string, string | number | boolean | null>;
}

const SAFE_META_KEYS_BY_EVENT: Record<string, string[]> = {
  package_purchased: ['packageName', 'isComplimentary'],
  package_redeemed: ['packageName', 'serviceName', 'quantityUsed'],
  package_cancelled: ['packageName'],
  package_redemption_reversed: ['packageName', 'quantityUsed'],
  refund_issued: ['packageName', 'isFullRefund'],
};

export function toPortalTimelineEventDto(row: {
  id: string;
  eventType: sms_customerTimelineEvents_eventType;
  eventCategory: sms_customerTimelineEvents_category;
  eventSummary: string;
  eventAmount: { toString(): string } | null;
  currencyCode: string | null;
  currencyDecimalPlaces: number | null;
  metadata: unknown;
  occurredAt: Date;
  isVoided: boolean;
  voidedAt: Date | null;
  sourceRecordId: string | null;
  branch: { id: string; name: string } | null;
}): PortalTimelineEventDto {
  const decimals = row.currencyDecimalPlaces === 0 ? 0 : 2;
  const amountNum =
    row.eventAmount !== null && row.eventAmount !== undefined
      ? CommonMoneyUtil.minorUnitsToNumber(
          CommonMoneyUtil.decimalToMinorUnits(row.eventAmount.toString(), decimals),
          decimals,
        )
      : null;

  const displayMeta: Record<string, string | number | boolean | null> = {};
  const allowedMetaKeys = SAFE_META_KEYS_BY_EVENT[row.eventType] ?? [];
  if (row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)) {
    const raw = row.metadata as Record<string, unknown>;
    for (const key of allowedMetaKeys) {
      const val = raw[key];
      if (
        typeof val === 'string' ||
        typeof val === 'number' ||
        typeof val === 'boolean' ||
        val === null
      ) {
        displayMeta[key] = val;
      }
    }
  }

  return {
    id: row.id,
    eventType: row.eventType,
    eventCategory: row.eventCategory,
    eventSummary: row.eventSummary,
    eventAmount: amountNum,
    currencyCode: row.currencyCode,
    currencyDecimalPlaces: row.currencyDecimalPlaces,
    occurredAt: row.occurredAt.toISOString(),
    isVoided: row.isVoided,
    voidedAt: row.voidedAt ? row.voidedAt.toISOString() : null,
    branch: row.branch ? { id: row.branch.id, name: row.branch.name } : null,
    sourceRecordId: row.sourceRecordId,
    canExpand: Boolean(row.sourceRecordId && EXPANDABLE_PORTAL_TYPES.has(row.eventType)),
    displayMeta,
  };
}
