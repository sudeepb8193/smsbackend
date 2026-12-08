import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_resourceBlockedTime_reasonCategory } from '@prisma/client';

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export class CreateResourceBlockDto {
  @IsUUID('4', { message: 'Valid resource ID is required' })
  @IsNotEmpty({ message: 'Resource is required' })
  resourceId: string;

  @IsUUID('4', { message: 'Valid branch ID is required' })
  @IsNotEmpty({ message: 'Branch is required' })
  branchId: string;

  @IsDateString({}, { message: 'Valid block date (YYYY-MM-DD) is required' })
  @IsNotEmpty({ message: 'Block date is required' })
  blockDate: string;

  @Matches(TIME_PATTERN, { message: 'startTime must be in HH:mm format' })
  @IsNotEmpty({ message: 'Start time is required' })
  startTime: string;

  @Matches(TIME_PATTERN, { message: 'endTime must be in HH:mm format' })
  @IsNotEmpty({ message: 'End time is required' })
  endTime: string;

  @IsEnum(sms_resourceBlockedTime_reasonCategory, {
    message: 'Reason category must be maintenance, private_booking, cleaning, or other',
  })
  @IsOptional()
  reasonCategory?: sms_resourceBlockedTime_reasonCategory =
    sms_resourceBlockedTime_reasonCategory.other;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Note must not exceed 255 characters' })
  note?: string | null;

  @IsOptional()
  @IsBoolean()
  isRecurring?: boolean = false;

  @IsOptional()
  @IsDateString({}, { message: 'Valid recurrence end date (YYYY-MM-DD) is required' })
  recurrenceEndDate?: string | null;
}

export class BulkCreateResourceBlockDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Select at least one resource to block' })
  @IsUUID('4', { each: true, message: 'Each resourceId must be a valid UUID' })
  resourceIds: string[];

  @IsUUID('4', { message: 'Valid branch ID is required' })
  @IsNotEmpty({ message: 'Branch is required' })
  branchId: string;

  @IsDateString({}, { message: 'Valid block date (YYYY-MM-DD) is required' })
  @IsNotEmpty({ message: 'Block date is required' })
  blockDate: string;

  @Matches(TIME_PATTERN, { message: 'startTime must be in HH:mm format' })
  @IsNotEmpty({ message: 'Start time is required' })
  startTime: string;

  @Matches(TIME_PATTERN, { message: 'endTime must be in HH:mm format' })
  @IsNotEmpty({ message: 'End time is required' })
  endTime: string;

  @IsEnum(sms_resourceBlockedTime_reasonCategory, {
    message: 'Reason category must be maintenance, private_booking, cleaning, or other',
  })
  @IsOptional()
  reasonCategory?: sms_resourceBlockedTime_reasonCategory =
    sms_resourceBlockedTime_reasonCategory.other;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Note must not exceed 255 characters' })
  note?: string | null;

  @IsOptional()
  @IsBoolean()
  isRecurring?: boolean = false;

  @IsOptional()
  @IsDateString({}, { message: 'Valid recurrence end date (YYYY-MM-DD) is required' })
  recurrenceEndDate?: string | null;
}

export class UpdateResourceBlockDto {
  @IsOptional()
  @IsDateString({}, { message: 'Valid block date (YYYY-MM-DD) is required' })
  blockDate?: string;

  @IsOptional()
  @Matches(TIME_PATTERN, { message: 'startTime must be in HH:mm format' })
  startTime?: string;

  @IsOptional()
  @Matches(TIME_PATTERN, { message: 'endTime must be in HH:mm format' })
  endTime?: string;

  @IsOptional()
  @IsEnum(sms_resourceBlockedTime_reasonCategory, {
    message: 'Reason category must be maintenance, private_booking, cleaning, or other',
  })
  reasonCategory?: sms_resourceBlockedTime_reasonCategory;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Note must not exceed 255 characters' })
  note?: string | null;

  @IsOptional()
  @IsBoolean()
  isRecurring?: boolean;

  @IsOptional()
  @IsDateString({}, { message: 'Valid recurrence end date (YYYY-MM-DD) is required' })
  recurrenceEndDate?: string | null;
}

export class CheckResourceBlockConflictsDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  resourceIds: string[];

  @IsUUID('4')
  branchId: string;

  @IsDateString()
  blockDate: string;

  @Matches(TIME_PATTERN)
  startTime: string;

  @Matches(TIME_PATTERN)
  endTime: string;

  @IsOptional()
  @IsBoolean()
  isRecurring?: boolean = false;

  @IsOptional()
  @IsDateString()
  recurrenceEndDate?: string | null;

  @IsOptional()
  @IsUUID('4')
  excludeBlockId?: string;
}

export class QueryResourceBlockDto {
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
  @IsEnum(sms_resourceBlockedTime_reasonCategory)
  reasonCategory?: sms_resourceBlockedTime_reasonCategory;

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
