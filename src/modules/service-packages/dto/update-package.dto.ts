import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  sms_activeInactive,
  sms_servicePackages_usageLimitType,
  sms_servicePackages_validityType,
} from '@prisma/client';

export class UpdateServicePackageDto {
  @IsString()
  @IsOptional()
  @MaxLength(150, { message: 'Package name cannot exceed 150 characters' })
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(160, { message: 'Slug cannot exceed 160 characters' })
  slug?: string;

  @IsString()
  @IsOptional()
  @MaxLength(5000, { message: 'Description cannot exceed 5000 characters' })
  description?: string | null;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Package price must have at most 2 decimal places' })
  @IsPositive({ message: 'Package catalog price must be greater than zero' })
  @Max(99999999.99, { message: 'Package price cannot exceed 99,999,999.99' })
  @IsOptional()
  packagePriceAmount?: number;

  @IsEnum(sms_servicePackages_validityType, {
    message: 'validityType must be days_from_purchase or fixed_date',
  })
  @IsOptional()
  validityType?: sms_servicePackages_validityType;

  @ValidateIf((o) => o.validityDays !== null && o.validityDays !== undefined)
  @Type(() => Number)
  @IsInt({ message: 'validityDays must be a whole number of days' })
  @Min(1, { message: 'validityDays must be at least 1 day' })
  @Max(3650, { message: 'validityDays cannot exceed 3650 days (10 years)' })
  @IsOptional()
  validityDays?: number | null;

  @ValidateIf((o) => o.fixedExpiryDate !== null && o.fixedExpiryDate !== undefined)
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'fixedExpiryDate must be a valid YYYY-MM-DD calendar date',
  })
  @IsOptional()
  fixedExpiryDate?: string | null;

  @IsEnum(sms_servicePackages_usageLimitType, {
    message: 'usageLimitType must be fixed_count or unlimited_within_validity',
  })
  @IsOptional()
  usageLimitType?: sms_servicePackages_usageLimitType;

  @IsString()
  @IsOptional()
  @MaxLength(500, { message: 'imageUrl cannot exceed 500 characters' })
  imageUrl?: string | null;

  @IsEnum(sms_activeInactive, { message: 'status must be active or inactive' })
  @IsOptional()
  status?: sms_activeInactive;

  @IsBoolean()
  @IsOptional()
  convertExistingQuantitiesToOne?: boolean;
}

export class UpdatePackageStatusDto {
  @IsEnum(sms_activeInactive, { message: 'status must be active or inactive' })
  status: sms_activeInactive;
}
