import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  sms_appointmentCancellations_reason,
  sms_appointmentServices_status,
  sms_appointments_status,
  sms_organizationSettings_appointmentConfirmationMode,
} from '@prisma/client';

export class TransitionAppointmentStatusDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsEnum(sms_appointments_status)
  status!: sms_appointments_status;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}

export class CheckInAppointmentDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}

export class UpdateAppointmentServiceStatusDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsEnum(sms_appointmentServices_status)
  status!: sms_appointmentServices_status;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}

export class RescheduleLineStaffOverrideDto {
  @IsUUID()
  lineItemId!: string;

  @IsUUID()
  staffId!: string;

  @IsOptional()
  @IsUUID()
  preferredResourceId?: string;
}

export class RescheduleAppointmentDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'newDate must be formatted as YYYY-MM-DD',
  })
  newDate!: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, {
    message: 'newStartTime must be formatted as HH:mm (24-hour)',
  })
  newStartTime!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;

  @IsOptional()
  @IsBoolean()
  overrideCutoff?: boolean = false;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RescheduleLineStaffOverrideDto)
  staffOverrides?: RescheduleLineStaffOverrideDto[];
}

export class CancelAppointmentDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsEnum(sms_appointmentCancellations_reason)
  cancellationReason!: sms_appointmentCancellations_reason;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  cancellationNotes?: string;

  @IsOptional()
  @IsBoolean()
  waiveFee?: boolean = false;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  feeWaiveReason?: string;

  @IsOptional()
  @IsBoolean()
  hasValidPaymentMethod?: boolean = true;
}

export class MarkNoShowDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  notes?: string;

  @IsOptional()
  @IsBoolean()
  waiveFee?: boolean = false;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  feeWaiveReason?: string;

  @IsOptional()
  @IsBoolean()
  hasValidPaymentMethod?: boolean = true;
}

export class WaiveAppointmentFeeDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @IsNotEmpty({ message: 'A waiver reason is required' })
  @MaxLength(255)
  reason!: string;
}

export class ReassignResourceBookingDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  newResourceId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}

export class UpdateAppointmentPoliciesDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsEnum(sms_organizationSettings_appointmentConfirmationMode)
  appointmentConfirmationMode?: sms_organizationSettings_appointmentConfirmationMode;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  noShowRiskWindowDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  noShowRiskThreshold?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10080)
  rescheduleCutoffMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10080)
  cancellationCutoffMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999999)
  cancellationFeeAmount?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1440)
  noShowGracePeriodMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999999)
  noShowFeeAmount?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  cancellationPolicyText?: string | null;

  @IsOptional()
  @IsBoolean()
  onlineBookingEnabled?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10080)
  minBookingLeadMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  maxBookingAdvanceDays?: number;
}
