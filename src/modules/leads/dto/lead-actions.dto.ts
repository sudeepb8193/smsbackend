import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import {
  sms_leadFollowUps_outcome,
  sms_leadFollowUps_type,
  sms_leadStatusLogs_lostReasonCategory,
  sms_leads_status,
} from '@prisma/client';

export class AssignLeadDto {
  @IsUUID('4', { message: 'Valid staffId is required' })
  staffId!: string;

  @IsOptional()
  @IsBoolean()
  confirmCrossBranch?: boolean;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class BulkAssignLeadsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Select at least one lead to reassign' })
  @ArrayMaxSize(100, { message: 'Cannot reassign more than 100 leads at once' })
  @IsUUID('4', { each: true })
  leadIds!: string[];

  @IsUUID('4', { message: 'Valid target staffId is required' })
  staffId!: string;

  @IsOptional()
  @IsBoolean()
  confirmCrossBranch?: boolean;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class CreateFollowUpDto {
  @IsEnum(sms_leadFollowUps_type, {
    message:
      'Follow-up type must be one of: call, email, sms, whatsapp, in_person, other',
  })
  followUpType!: sms_leadFollowUps_type;

  @IsEnum(sms_leadFollowUps_outcome, {
    message:
      'Follow-up outcome must be one of: no_answer, interested, not_interested, callback_requested, converted, other',
  })
  outcome!: sms_leadFollowUps_outcome;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Notes cannot exceed 500 characters' })
  notes?: string;

  @IsOptional()
  @IsDateString({}, { message: 'nextFollowUpAt must be a valid ISO date/time' })
  nextFollowUpAt?: string | null;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class TransitionStatusDto {
  @IsEnum(sms_leads_status, {
    message: 'Invalid target lead status',
  })
  toStatus!: sms_leads_status;

  @IsOptional()
  @IsEnum(sms_leadStatusLogs_lostReasonCategory)
  lostReasonCategory?: sms_leadStatusLogs_lostReasonCategory;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  lostReasonNotes?: string;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class MarkLeadLostDto {
  @IsEnum(sms_leadStatusLogs_lostReasonCategory, {
    message:
      'Lost reason must be one of: price, timing, chose_competitor, unresponsive, other',
  })
  @IsNotEmpty({ message: 'Lost reason category is required' })
  lostReasonCategory!: sms_leadStatusLogs_lostReasonCategory;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Lost reason notes cannot exceed 255 characters' })
  lostReasonNotes?: string;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class ReopenLeadDto {
  @IsOptional()
  @IsEnum(sms_leads_status)
  targetStatus?: sms_leads_status;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class ConvertLeadDto {
  @IsOptional()
  @IsUUID('4')
  linkExistingCustomerId?: string;

  @IsOptional()
  @IsBoolean()
  confirmFuzzyDuplicate?: boolean;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class UpdateLeadSettingsDto {
  @IsOptional()
  @IsBoolean()
  leadAutoAssignEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  leadWebhookSecret?: string | null;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}
