import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_commission_type } from '@prisma/client';
import { MAX_ADDON_PRICE_AMOUNT } from '../constants/addon.constants';

export class UpdateAddonCommissionDto {
  @IsBoolean()
  isCommissionEligible: boolean;

  @IsEnum(sms_commission_type, {
    message: 'commissionType must be percentage or fixed',
  })
  @IsOptional()
  commissionType?: sms_commission_type = sms_commission_type.percentage;

  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'commissionValue must have at most 2 decimal places' },
  )
  @Min(0, { message: 'commissionValue cannot be negative' })
  @Max(MAX_ADDON_PRICE_AMOUNT, {
    message: `commissionValue cannot exceed ${MAX_ADDON_PRICE_AMOUNT}`,
  })
  @IsOptional()
  commissionValue?: number = 0;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effectiveFrom must be a valid YYYY-MM-DD date',
  })
  @IsNotEmpty({ message: 'effectiveFrom is required' })
  effectiveFrom: string;

  @ValidateIf((o) => o.effectiveTo !== null && o.effectiveTo !== undefined && o.effectiveTo !== '')
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effectiveTo must be a valid YYYY-MM-DD date',
  })
  @IsOptional()
  effectiveTo?: string | null;
}

export class EvaluateAddonCommissionDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_ADDON_PRICE_AMOUNT)
  @IsOptional()
  unitPriceAmount?: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  @IsOptional()
  quantity?: number = 1;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'transactionDate must be a valid YYYY-MM-DD date',
  })
  @IsOptional()
  transactionDate?: string;
}
