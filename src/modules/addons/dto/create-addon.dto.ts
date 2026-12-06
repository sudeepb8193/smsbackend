import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_activeInactive, sms_addons_addonType } from '@prisma/client';
import {
  MAX_ADDON_DURATION_MINUTES,
  MAX_ADDON_PRICE_AMOUNT,
} from '../constants/addon.constants';

export class CreateAddonDto {
  @IsEnum(sms_addons_addonType, {
    message: 'addonType must be service_addon or product_addon',
  })
  @IsNotEmpty({ message: 'addonType is required' })
  addonType: sms_addons_addonType;

  @IsString()
  @IsNotEmpty({ message: 'Add-on name is required' })
  @MaxLength(150, { message: 'Add-on name cannot exceed 150 characters' })
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(160, { message: 'Slug cannot exceed 160 characters' })
  slug?: string;

  @IsString()
  @IsOptional()
  @MaxLength(255, { message: 'Description cannot exceed 255 characters' })
  description?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(500, { message: 'imageUrl cannot exceed 500 characters' })
  imageUrl?: string | null;

  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'Price must be a valid number with up to 2 decimal places' },
  )
  @Min(0, { message: 'Price cannot be negative' })
  @Max(MAX_ADDON_PRICE_AMOUNT, {
    message: `Price cannot exceed ${MAX_ADDON_PRICE_AMOUNT}`,
  })
  priceAmount: number;

  @ValidateIf((o) => o.durationMinutes !== null && o.durationMinutes !== undefined)
  @Type(() => Number)
  @IsInt({ message: 'Duration must be a whole number of minutes' })
  @Min(1, { message: 'Duration must be greater than zero' })
  @Max(MAX_ADDON_DURATION_MINUTES, {
    message: `Duration cannot exceed ${MAX_ADDON_DURATION_MINUTES} minutes`,
  })
  @IsOptional()
  durationMinutes?: number | null;

  @ValidateIf((o) => o.linkedProductId !== null && o.linkedProductId !== undefined)
  @IsUUID('4', { message: 'linkedProductId must be a valid UUID' })
  @IsOptional()
  linkedProductId?: string | null;

  @IsBoolean()
  @IsOptional()
  onlineBookingEnabled?: boolean = false;

  @IsEnum(sms_activeInactive, {
    message: 'status must be active or inactive',
  })
  @IsOptional()
  status?: sms_activeInactive = sms_activeInactive.active;
}
