import {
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
import { Type } from 'class-transformer';
import {
  sms_activeInactive,
  sms_servicePackages_usageLimitType,
  sms_servicePackages_validityType,
} from '@prisma/client';

export class QueryServicePackagesDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number = 10;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  search?: string;

  @IsEnum(sms_activeInactive)
  @IsOptional()
  status?: sms_activeInactive;

  @IsUUID('4')
  @IsOptional()
  branchId?: string;

  @IsEnum(sms_servicePackages_usageLimitType)
  @IsOptional()
  usageLimitType?: sms_servicePackages_usageLimitType;

  @IsEnum(sms_servicePackages_validityType)
  @IsOptional()
  validityType?: sms_servicePackages_validityType;

  @IsIn(['createdAt', 'updatedAt', 'name', 'packagePriceAmount'])
  @IsOptional()
  sortBy?: 'createdAt' | 'updatedAt' | 'name' | 'packagePriceAmount' = 'createdAt';

  @IsIn(['asc', 'desc'])
  @IsOptional()
  sortOrder?: 'asc' | 'desc' = 'desc';
}
