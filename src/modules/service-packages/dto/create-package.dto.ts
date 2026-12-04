import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  sms_activeInactive,
  sms_servicePackages_usageLimitType,
  sms_servicePackages_validityType,
} from '@prisma/client';

export class PackageCompositionItemDto {
  @IsUUID('4', { message: 'Each composition item must reference a valid service UUID' })
  @IsNotEmpty({ message: 'serviceId is required' })
  serviceId: string;

  @ValidateIf((o) => o.quantityIncluded !== null && o.quantityIncluded !== undefined)
  @Type(() => Number)
  @IsInt({ message: 'quantityIncluded must be an integer' })
  @IsPositive({ message: 'quantityIncluded must be greater than zero' })
  @Max(1000, { message: 'quantityIncluded cannot exceed 1000' })
  @IsOptional()
  quantityIncluded?: number | null;
}

export class CreateServicePackageDto {
  @IsString()
  @IsNotEmpty({ message: 'Package name is required' })
  @MaxLength(150, { message: 'Package name cannot exceed 150 characters' })
  name: string;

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
  packagePriceAmount: number;

  @IsEnum(sms_servicePackages_validityType, {
    message: 'validityType must be days_from_purchase or fixed_date',
  })
  @IsOptional()
  validityType?: sms_servicePackages_validityType =
    sms_servicePackages_validityType.days_from_purchase;

  @ValidateIf(
    (o) =>
      !o.validityType ||
      o.validityType === sms_servicePackages_validityType.days_from_purchase ||
      (o.validityDays !== undefined && o.validityDays !== null),
  )
  @Type(() => Number)
  @IsInt({ message: 'validityDays must be a whole number of days' })
  @Min(1, { message: 'validityDays must be at least 1 day' })
  @Max(3650, { message: 'validityDays cannot exceed 3650 days (10 years)' })
  @IsOptional()
  validityDays?: number | null;

  @ValidateIf(
    (o) =>
      o.validityType === sms_servicePackages_validityType.fixed_date ||
      (o.fixedExpiryDate !== undefined && o.fixedExpiryDate !== null),
  )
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
  usageLimitType?: sms_servicePackages_usageLimitType =
    sms_servicePackages_usageLimitType.fixed_count;

  @IsBoolean()
  @IsOptional()
  availableEverywhere?: boolean = true;

  @IsString()
  @IsOptional()
  @MaxLength(500, { message: 'imageUrl cannot exceed 500 characters' })
  imageUrl?: string | null;

  @IsEnum(sms_activeInactive, { message: 'status must be active or inactive' })
  @IsOptional()
  status?: sms_activeInactive = sms_activeInactive.active;

  @IsArray()
  @ArrayMaxSize(100, { message: 'Package cannot contain more than 100 services' })
  @ValidateNested({ each: true })
  @Type(() => PackageCompositionItemDto)
  @IsOptional()
  items?: PackageCompositionItemDto[];

  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('4', { each: true, message: 'Each branchId must be a valid UUID' })
  @IsOptional()
  branchIds?: string[];
}
