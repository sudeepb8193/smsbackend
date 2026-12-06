import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { sms_activeInactive, sms_addons_addonType } from '@prisma/client';
import {
  DEFAULT_ADDON_PAGE_SIZE,
  MAX_ADDON_PAGE_SIZE,
} from '../constants/addon.constants';

export class QueryAddonDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(sms_addons_addonType, {
    message: 'addonType must be service_addon or product_addon',
  })
  addonType?: sms_addons_addonType;

  @IsOptional()
  @IsEnum(sms_activeInactive, {
    message: 'status must be active or inactive',
  })
  status?: sms_activeInactive;

  @IsOptional()
  @IsUUID('4', { message: 'branchId must be a valid UUID' })
  branchId?: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true || value === 1 || value === '1') {
      return true;
    }
    if (value === 'false' || value === false || value === 0 || value === '0') {
      return false;
    }
    return undefined;
  })
  @IsBoolean()
  onlineBookingEnabled?: boolean;

  @IsOptional()
  @IsEnum(['name', 'priceAmount', 'durationMinutes', 'createdAt', 'updatedAt'])
  sortBy?:
    | 'name'
    | 'priceAmount'
    | 'durationMinutes'
    | 'createdAt'
    | 'updatedAt' = 'createdAt';

  @IsOptional()
  @IsEnum(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ADDON_PAGE_SIZE)
  limit?: number = DEFAULT_ADDON_PAGE_SIZE;
}
