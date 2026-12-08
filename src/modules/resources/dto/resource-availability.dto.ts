import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export class ResourceAvailabilityQueryDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsDateString({}, { message: 'Valid date (YYYY-MM-DD) is required' })
  @IsNotEmpty({ message: 'Date is required' })
  date: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(480)
  slotDurationMinutes?: number = 30;
}

export class BranchResourceAvailabilityQueryDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsUUID('4', { message: 'Valid branchId is required' })
  @IsNotEmpty({ message: 'branchId is required' })
  branchId: string;

  @IsDateString({}, { message: 'Valid date (YYYY-MM-DD) is required' })
  @IsNotEmpty({ message: 'Date is required' })
  date: string;

  @IsOptional()
  @IsUUID('4')
  resourceTypeId?: string;

  @IsOptional()
  @IsUUID('4')
  serviceId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(480)
  slotDurationMinutes?: number = 30;
}

export class CheckServiceResourceSlotDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsUUID('4')
  branchId: string;

  @IsUUID('4')
  serviceId: string;

  @IsDateString()
  date: string;

  @Matches(TIME_PATTERN, { message: 'startTime must be HH:mm' })
  startTime: string;

  @Matches(TIME_PATTERN, { message: 'endTime must be HH:mm' })
  endTime: string;
}
