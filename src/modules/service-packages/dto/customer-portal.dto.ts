import {
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class InitiateCustomerLinkDto {
  @IsUUID('4')
  @IsOptional()
  customerId?: string;

  @IsEmail()
  @IsOptional()
  email?: string;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  phoneNumber?: string;
}

export class VerifyCustomerLinkDto {
  @IsUUID('4', { message: 'challengeId must be a valid UUID' })
  @IsNotEmpty()
  challengeId: string;

  @IsString()
  @IsNotEmpty({ message: 'Verification OTP or token is required' })
  @MinLength(4)
  @MaxLength(128)
  otpOrToken: string;
}

export class StaffLinkCustomerUserDto {
  @IsUUID('4', { message: 'userId must be a valid user UUID' })
  @IsNotEmpty()
  userId: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  reason?: string;
}

export class OwnerUnlinkCustomerUserDto {
  @IsString()
  @IsNotEmpty({ message: 'Reason is mandatory to unlink a customer account' })
  @MinLength(3)
  @MaxLength(255)
  reason: string;
}

export class QueryExpiringPurchasesDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  @IsOptional()
  days?: number = 7;

  @IsUUID('4')
  @IsOptional()
  branchId?: string;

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
}
