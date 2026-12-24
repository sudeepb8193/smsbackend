import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { sms_appointments_bookingSource } from '@prisma/client';

export class CreateAppointmentAddonDto {
  @IsUUID()
  addonId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  quantity?: number = 1;
}

export class CreateAppointmentServiceDto {
  @IsUUID()
  serviceId!: string;

  @IsOptional()
  @IsUUID()
  staffId?: string;

  @IsOptional()
  @IsUUID()
  preferredResourceId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  sequenceOrder?: number;

  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, {
    message: 'scheduledStartTime must be HH:mm',
  })
  scheduledStartTime?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateAppointmentAddonDto)
  addons?: CreateAppointmentAddonDto[];

  @IsOptional()
  @IsUUID()
  packageUsageLogId?: string;
}

export class CreateAppointmentDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsUUID()
  branchId!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'appointmentDate must be formatted as YYYY-MM-DD',
  })
  appointmentDate!: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, {
    message: 'startTime must be formatted as HH:mm (24-hour)',
  })
  startTime!: string;

  @IsOptional()
  @IsEnum(sms_appointments_bookingSource)
  bookingSource?: sms_appointments_bookingSource;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateAppointmentServiceDto)
  services!: CreateAppointmentServiceDto[];
}

export class UpdateAppointmentNotesDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class AddAppointmentServiceLineDto extends CreateAppointmentServiceDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}
