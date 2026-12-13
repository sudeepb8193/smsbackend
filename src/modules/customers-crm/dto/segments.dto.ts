import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  sms_activeInactive,
  sms_customerSegments_type,
} from '@prisma/client';

export class CreateSegmentDto {
  @IsString()
  @IsNotEmpty({ message: 'Segment name is required' })
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  @IsEnum(sms_customerSegments_type)
  segmentType!: sms_customerSegments_type;

  @IsOptional()
  @IsObject()
  ruleCriteria?: Record<string, unknown>;

  @IsOptional()
  @IsEnum(sms_activeInactive)
  status?: sms_activeInactive;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class UpdateSegmentDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  @IsOptional()
  @IsObject()
  ruleCriteria?: Record<string, unknown>;

  @IsOptional()
  @IsEnum(sms_activeInactive)
  status?: sms_activeInactive;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class QuerySegmentsDto {
  @IsOptional()
  @IsEnum(sms_customerSegments_type)
  segmentType?: sms_customerSegments_type;

  @IsOptional()
  @IsEnum(sms_activeInactive)
  status?: sms_activeInactive;

  @IsOptional()
  @IsString()
  @MaxLength(120)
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
  @Max(50)
  limit?: number = 10;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class BulkSegmentMembersDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Select at least 1 customer to add' })
  @ArrayMaxSize(200, { message: 'Cannot add more than 200 customers per batch' })
  @IsUUID('4', { each: true })
  customerIds!: string[];

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class QuerySegmentMembersDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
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

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}
