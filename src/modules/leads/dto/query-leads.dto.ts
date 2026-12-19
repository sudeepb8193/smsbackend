import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { sms_leads_source, sms_leads_status } from '@prisma/client';

function toBooleanOptional(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return undefined;
}

export class QueryLeadsDto {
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
  limit?: number = 20;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  perColumnLimit?: number = 20;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsEnum(sms_leads_status)
  status?: sms_leads_status;

  @IsOptional()
  @IsEnum(sms_leads_source)
  leadSource?: sms_leads_source;

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsUUID('4')
  assignedStaffId?: string;

  @IsOptional()
  @IsUUID('4')
  interestedServiceId?: string;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  @IsOptional()
  @Transform(({ value }) => toBooleanOptional(value))
  @IsBoolean()
  needsReassignment?: boolean;

  @IsOptional()
  @Transform(({ value }) => toBooleanOptional(value))
  @IsBoolean()
  needsContactInfo?: boolean;

  @IsOptional()
  @Transform(({ value }) => toBooleanOptional(value))
  @IsBoolean()
  unassignedOnly?: boolean;

  @IsOptional()
  @Transform(({ value }) => toBooleanOptional(value))
  @IsBoolean()
  myLeads?: boolean;

  @IsOptional()
  @IsIn(['createdAt', 'updatedAt', 'fullName', 'status', 'leadSource'])
  sortBy?: 'createdAt' | 'updatedAt' | 'fullName' | 'status' | 'leadSource' = 'createdAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class QueryDueFollowUpsDto {
  @IsOptional()
  @IsIn(['all', 'overdue', 'due_today', 'upcoming', 'unscheduled'])
  bucket?: 'all' | 'overdue' | 'due_today' | 'upcoming' | 'unscheduled' = 'all';

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsUUID('4')
  assignedStaffId?: string;

  @IsOptional()
  @Transform(({ value }) => toBooleanOptional(value))
  @IsBoolean()
  myLeads?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 50;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}
