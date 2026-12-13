import {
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
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_customerPackagePurchases_status } from '@prisma/client';

export class SellPackageDto {
  @IsUUID('4', { message: 'customerId must be a valid customer UUID' })
  @IsNotEmpty()
  customerId: string;

  @IsUUID('4', { message: 'branchId must be a valid branch UUID' })
  @IsOptional()
  branchId?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'pricePaidAmount must have at most 2 decimals' })
  @Min(0, { message: 'pricePaidAmount cannot be negative' })
  @Max(99999999.99)
  @IsOptional()
  pricePaidAmount?: number;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'purchaseDate must be YYYY-MM-DD' })
  @IsOptional()
  purchaseDate?: string;

  @IsUUID('4')
  @IsOptional()
  invoiceId?: string | null;

  @IsString()
  @IsNotEmpty({ message: 'idempotencyKey is required for package purchases' })
  @MinLength(4)
  @MaxLength(120)
  idempotencyKey: string;
}

export class RedeemPackageDto {
  @IsUUID('4', { message: 'serviceId must be a valid service UUID' })
  @IsNotEmpty()
  serviceId: string;

  @IsUUID('4', { message: 'branchId must be a valid branch UUID' })
  @IsOptional()
  branchId?: string;

  @IsUUID('4', { message: 'staffId must be a valid staff UUID' })
  @IsOptional()
  staffId?: string | null;

  @IsUUID('4', { message: 'appointmentId must be a valid UUID' })
  @IsOptional()
  appointmentId?: string | null;

  @Type(() => Number)
  @IsInt({ message: 'quantityUsed must be a positive integer' })
  @IsPositive({ message: 'quantityUsed must be at least 1' })
  @Max(100)
  @IsOptional()
  quantityUsed?: number = 1;

  @IsString()
  @IsNotEmpty({ message: 'idempotencyKey is required for every package redemption' })
  @MinLength(4)
  @MaxLength(120)
  idempotencyKey: string;
}

export class ReverseRedemptionDto {
  @IsString()
  @IsNotEmpty({ message: 'Reversal reason is mandatory for audit compliance' })
  @MinLength(3)
  @MaxLength(255)
  reason: string;
}

export class CancelPurchaseDto {
  @IsString()
  @IsNotEmpty({ message: 'Cancellation reason is mandatory for audit compliance' })
  @MinLength(3)
  @MaxLength(255)
  reason: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999999.99)
  @IsOptional()
  refundAmount?: number;

  @IsString()
  @IsNotEmpty({ message: 'idempotencyKey is required for package purchase cancellation' })
  @MinLength(4)
  @MaxLength(120)
  @Matches(/^[A-Za-z0-9:_-]{4,120}$/, {
    message: 'idempotencyKey may only contain letters, numbers, colons, underscores, or hyphens',
  })
  idempotencyKey!: string;
}

export class QueryPurchasesDto {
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

  @IsUUID('4')
  @IsOptional()
  customerId?: string;

  @IsUUID('4')
  @IsOptional()
  packageId?: string;

  @IsUUID('4')
  @IsOptional()
  branchId?: string;

  @IsEnum(sms_customerPackagePurchases_status)
  @IsOptional()
  status?: sms_customerPackagePurchases_status;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  search?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  @IsOptional()
  expiringWithinDays?: number;
}
