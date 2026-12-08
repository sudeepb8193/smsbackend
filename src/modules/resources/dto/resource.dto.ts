import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_resources_status } from '@prisma/client';

export class CreateResourceDto {
  @IsUUID('4', { message: 'Valid resource type ID is required' })
  @IsNotEmpty({ message: 'Resource type is required' })
  resourceTypeId: string;

  @IsUUID('4', { message: 'Valid branch ID is required' })
  @IsNotEmpty({ message: 'Branch is required' })
  branchId: string;

  @IsString()
  @IsNotEmpty({ message: 'Resource label is required' })
  @MaxLength(80, { message: 'Resource label must not exceed 80 characters' })
  label: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Capacity must be a positive whole number' })
  @IsPositive({ message: 'Capacity must be at least 1' })
  @Max(500, { message: 'Capacity cannot exceed 500' })
  capacity?: number = 1;

  @IsOptional()
  @IsEnum(sms_resources_status)
  status?: sms_resources_status = sms_resources_status.active;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Notes must not exceed 255 characters' })
  notes?: string;
}

export class BulkCreateResourcesDto {
  @IsUUID('4', { message: 'Valid resource type ID is required' })
  @IsNotEmpty({ message: 'Resource type is required' })
  resourceTypeId: string;

  @IsUUID('4', { message: 'Valid branch ID is required' })
  @IsNotEmpty({ message: 'Branch is required' })
  branchId: string;

  @IsString()
  @IsNotEmpty({ message: 'Starting label prefix is required' })
  @MaxLength(70, { message: 'Starting label prefix must not exceed 70 characters' })
  startingLabel: string;

  @Type(() => Number)
  @IsInt({ message: 'Quantity must be a whole number' })
  @Min(1, { message: 'Quantity must be at least 1' })
  @Max(100, { message: 'Bulk creation is limited to 100 resources at once' })
  quantity: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Starting number must be a whole number' })
  @Min(1, { message: 'Starting number must be at least 1' })
  startNumber?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Capacity must be a positive whole number' })
  @IsPositive({ message: 'Capacity must be at least 1' })
  @Max(500, { message: 'Capacity cannot exceed 500' })
  capacity?: number = 1;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Notes must not exceed 255 characters' })
  notes?: string;
}

export class UpdateResourceDto {
  @IsOptional()
  @IsUUID('4', { message: 'Valid resource type ID is required' })
  resourceTypeId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'Resource label cannot be empty' })
  @MaxLength(80, { message: 'Resource label must not exceed 80 characters' })
  label?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Capacity must be a positive whole number' })
  @IsPositive({ message: 'Capacity must be at least 1' })
  @Max(500, { message: 'Capacity cannot exceed 500' })
  capacity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Notes must not exceed 255 characters' })
  notes?: string | null;
}

export class UpdateResourceStatusDto {
  @IsEnum(sms_resources_status, {
    message: 'Status must be active, under_maintenance, or retired',
  })
  @IsNotEmpty({ message: 'Status is required' })
  status: sms_resources_status;

  @IsOptional()
  @IsBoolean()
  createMaintenanceLog?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reportedIssue?: string;
}

export class QueryResourceDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsUUID('4')
  resourceTypeId?: string;

  @IsOptional()
  @IsEnum(sms_resources_status)
  status?: sms_resources_status;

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
