import {
  IsString,
  IsNotEmpty,
  MaxLength,
  IsOptional,
  IsUUID,
  IsNumber,
  IsInt,
  IsPositive,
  Min,
  Max,
  IsBoolean,
  IsEnum,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_services_status } from '@prisma/client';

export class CreateServiceDto {
  @IsString()
  @IsNotEmpty({ message: 'Service name is required' })
  @MaxLength(150, { message: 'Service name cannot exceed 150 characters' })
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(160, { message: 'Slug cannot exceed 160 characters' })
  slug?: string;

  @IsUUID('4', { message: 'Valid category ID is required' })
  @IsNotEmpty({ message: 'Category is mandatory' })
  categoryId: string;

  @IsString()
  @IsOptional()
  description?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Base price must be a valid number with up to 2 decimal places' })
  @IsPositive({ message: 'Base price must be greater than zero' })
  @Max(99999999.99, { message: 'Base price cannot exceed 99,999,999.99' })
  basePriceAmount: number;

  @Type(() => Number)
  @IsInt({ message: 'Base duration must be a whole number of minutes' })
  @IsPositive({ message: 'Base duration must be greater than zero' })
  @Max(1440, { message: 'Base duration cannot exceed 1,440 minutes (24 hours)' })
  baseDurationMinutes: number;

  @IsBoolean()
  @IsOptional()
  isTaxInclusive?: boolean = false;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Tax rate override must be a number' })
  @Min(0, { message: 'Tax rate override cannot be negative' })
  @Max(100, { message: 'Tax rate override cannot exceed 100%' })
  @IsOptional()
  taxRateOverridePercentage?: number | null;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Default discount must be a number' })
  @Min(0, { message: 'Default discount percentage cannot be negative' })
  @Max(100, { message: 'Default discount percentage cannot exceed 100%' })
  @IsOptional()
  defaultDiscountPercentage?: number = 0;

  @IsBoolean()
  @IsOptional()
  onlineBookingEnabled?: boolean = true;

  @IsEnum(sms_services_status, { message: 'Status must be active, inactive, or discontinued' })
  @IsOptional()
  status?: sms_services_status = sms_services_status.active;
}
