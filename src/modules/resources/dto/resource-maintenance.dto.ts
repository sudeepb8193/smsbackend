import {
  IsBoolean,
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
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  sms_resourceMaintenanceLogs_maintenanceType,
  sms_resourceMaintenanceLogs_status,
} from '@prisma/client';

export class CreateMaintenanceLogDto {
  @IsUUID('4', { message: 'Valid resource ID is required' })
  @IsNotEmpty({ message: 'Resource is required' })
  resourceId: string;

  @IsEnum(sms_resourceMaintenanceLogs_maintenanceType, {
    message: 'Maintenance type must be scheduled, breakdown, or inspection',
  })
  @IsNotEmpty({ message: 'Maintenance type is required' })
  maintenanceType: sms_resourceMaintenanceLogs_maintenanceType;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Reported issue must not exceed 255 characters' })
  reportedIssue?: string | null;

  @IsDateString({}, { message: 'Valid start date (YYYY-MM-DD) is required' })
  @IsNotEmpty({ message: 'Start date is required' })
  startDate: string;

  @IsOptional()
  @IsDateString({}, { message: 'Valid end date (YYYY-MM-DD) is required' })
  endDate?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Cost amount must be a valid monetary value' })
  @Min(0, { message: 'Cost amount cannot be negative' })
  @Max(99999999.99, { message: 'Cost amount exceeds maximum limit' })
  costAmount?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(150, { message: 'Vendor name must not exceed 150 characters' })
  vendorName?: string | null;

  @IsOptional()
  @IsEnum(sms_resourceMaintenanceLogs_status, {
    message: 'Status must be open, in_progress, or completed',
  })
  status?: sms_resourceMaintenanceLogs_status = sms_resourceMaintenanceLogs_status.open;

  @IsOptional()
  @IsBoolean()
  setResourceUnderMaintenance?: boolean;

  @IsOptional()
  @IsBoolean()
  reactivateResource?: boolean;
}

export class UpdateMaintenanceLogDto {
  @IsOptional()
  @IsEnum(sms_resourceMaintenanceLogs_maintenanceType, {
    message: 'Maintenance type must be scheduled, breakdown, or inspection',
  })
  maintenanceType?: sms_resourceMaintenanceLogs_maintenanceType;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Reported issue must not exceed 255 characters' })
  reportedIssue?: string | null;

  @IsOptional()
  @IsDateString({}, { message: 'Valid start date (YYYY-MM-DD) is required' })
  startDate?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Valid end date (YYYY-MM-DD) is required' })
  endDate?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Cost amount must be a valid monetary value' })
  @Min(0, { message: 'Cost amount cannot be negative' })
  @Max(99999999.99, { message: 'Cost amount exceeds maximum limit' })
  costAmount?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(150, { message: 'Vendor name must not exceed 150 characters' })
  vendorName?: string | null;

  @IsOptional()
  @IsEnum(sms_resourceMaintenanceLogs_status, {
    message: 'Status must be open, in_progress, or completed',
  })
  status?: sms_resourceMaintenanceLogs_status;

  @IsOptional()
  @IsBoolean()
  setResourceUnderMaintenance?: boolean;

  @IsOptional()
  @IsBoolean()
  reactivateResource?: boolean;
}

export class UpdateMaintenanceStatusDto {
  @IsEnum(sms_resourceMaintenanceLogs_status, {
    message: 'Status must be open, in_progress, or completed',
  })
  @IsNotEmpty({ message: 'Status is required' })
  status: sms_resourceMaintenanceLogs_status;

  @IsOptional()
  @IsDateString()
  endDate?: string | null;

  @IsOptional()
  @IsBoolean()
  reactivateResource?: boolean;

  @IsOptional()
  @IsBoolean()
  setResourceUnderMaintenance?: boolean;
}

export class QueryMaintenanceLogDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsUUID('4')
  resourceId?: string;

  @IsOptional()
  @IsEnum(sms_resourceMaintenanceLogs_maintenanceType)
  maintenanceType?: sms_resourceMaintenanceLogs_maintenanceType;

  @IsOptional()
  @IsEnum(sms_resourceMaintenanceLogs_status)
  status?: sms_resourceMaintenanceLogs_status;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;
}
