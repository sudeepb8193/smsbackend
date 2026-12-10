import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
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
import {
  sms_customers_registrationSource,
  sms_customers_status,
} from '@prisma/client';

export class QueryCustomersDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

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
  cursor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsEnum(sms_customers_status)
  status?: sms_customers_status;

  @IsOptional()
  @IsEnum(sms_customers_registrationSource)
  registrationSource?: sms_customers_registrationSource;

  @IsOptional()
  @IsUUID('4')
  registeredBranchId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  tag?: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return undefined;
  })
  @IsBoolean()
  marketingOptIn?: boolean;

  @IsOptional()
  @IsIn(['createdAt', 'fullName', 'customerCode'])
  sortBy?: 'createdAt' | 'fullName' | 'customerCode' = 'createdAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}

export class DuplicateCheckQueryDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phoneNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  phoneCountryCode?: string;

  @IsOptional()
  @IsUUID('4')
  registeredBranchId?: string;

  @IsOptional()
  @IsUUID('4')
  excludeCustomerId?: string;
}
