import {
  IsBoolean,
  IsEnum,
  IsNumber,
  Min,
  Max,
  IsDateString,
  IsOptional,
  IsNotEmpty,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_commission_type } from '@prisma/client';

export class UpdateCommissionDefaultsDto {
  @IsBoolean()
  isCommissionEligible: boolean;

  @IsEnum(sms_commission_type, { message: 'Commission type must be percentage or fixed' })
  @IsOptional()
  commissionType?: sms_commission_type = sms_commission_type.percentage;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Commission value must be a valid number with up to 2 decimal places' })
  @Min(0, { message: 'Commission value cannot be negative' })
  @Max(99999999.99, { message: 'Commission value cannot exceed 99,999,999.99' })
  @IsOptional()
  commissionValue?: number = 0;

  @IsDateString({}, { message: 'Effective from must be a valid date' })
  @IsNotEmpty()
  effectiveFrom: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string | null;
}
