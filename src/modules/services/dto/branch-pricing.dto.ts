import {
  IsUUID,
  IsNotEmpty,
  IsNumber,
  IsInt,
  IsPositive,
  IsOptional,
  IsDateString,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateBranchPricingDto {
  @IsUUID('4', { message: 'Valid branch ID is required' })
  @IsNotEmpty()
  branchId: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Price amount must be a valid number with up to 2 decimal places' })
  @IsPositive({ message: 'Price amount must be greater than zero' })
  @Max(99999999.99, { message: 'Override price cannot exceed 99,999,999.99' })
  priceAmount: number;

  @Type(() => Number)
  @IsInt({ message: 'Duration override must be a whole number of minutes' })
  @IsPositive({ message: 'Duration override must be greater than zero' })
  @Max(1440, { message: 'Duration override cannot exceed 1,440 minutes (24 hours)' })
  @IsOptional()
  durationOverrideMinutes?: number | null;

  @IsDateString({}, { message: 'Effective from must be a valid date string (YYYY-MM-DD)' })
  @IsNotEmpty()
  effectiveFrom: string;

  @IsDateString({}, { message: 'Effective to must be a valid date string (YYYY-MM-DD)' })
  @IsOptional()
  effectiveTo?: string | null;
}

export class UpdateBranchPricingDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Price amount must be a valid number with up to 2 decimal places' })
  @IsPositive({ message: 'Price amount must be greater than zero' })
  @Max(99999999.99, { message: 'Override price cannot exceed 99,999,999.99' })
  @IsOptional()
  priceAmount?: number;

  @Type(() => Number)
  @IsInt({ message: 'Duration override must be a whole number of minutes' })
  @IsPositive({ message: 'Duration override must be greater than zero' })
  @Max(1440, { message: 'Duration override cannot exceed 1,440 minutes (24 hours)' })
  @IsOptional()
  durationOverrideMinutes?: number | null;

  @IsDateString({}, { message: 'Effective from must be a valid date string (YYYY-MM-DD)' })
  @IsOptional()
  effectiveFrom?: string;

  @IsDateString({}, { message: 'Effective to must be a valid date string (YYYY-MM-DD)' })
  @IsOptional()
  effectiveTo?: string | null;
}

export class BulkPriceAdjustmentDto {
  @IsOptional()
  @IsUUID('4', { each: true })
  serviceIds?: string[];

  @IsOptional()
  @IsUUID('4', { each: true })
  branchIds?: string[];

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Percentage change must be a valid number' })
  @Min(-99, { message: 'Percentage decrease cannot exceed -99%' })
  @Max(1000, { message: 'Percentage increase cannot exceed 1,000%' })
  percentageChange: number; // e.g. 5 for +5%, -10 for -10%

  @IsDateString({}, { message: 'Effective from must be a valid date string' })
  @IsNotEmpty()
  effectiveFrom: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string | null;

  @IsOptional()
  previewOnly?: boolean = false;
}
