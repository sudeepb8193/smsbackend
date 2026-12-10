import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  sms_customerPreferences_communicationChannel,
  sms_customers_status,
  sms_staff_gender,
} from '@prisma/client';

export class UpdateCustomerDto {
  @IsOptional()
  @IsString()
  @Length(2, 150)
  fullName?: string;

  @IsOptional()
  @IsEmail({}, { message: 'Valid email address is required' })
  @MaxLength(150)
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  phoneCountryCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string | null;

  @IsOptional()
  @IsDateString()
  dateOfBirth?: string | null;

  @IsOptional()
  @IsEnum(sms_staff_gender)
  gender?: sms_staff_gender | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  profilePhotoUrl?: string | null;

  @IsOptional()
  @IsUUID('4')
  registeredBranchId?: string | null;

  @IsOptional()
  @IsBoolean()
  confirmFuzzyDuplicate?: boolean;
}

export class UpdateCustomerStatusDto {
  @IsNotEmpty()
  @IsEnum(sms_customers_status)
  status: sms_customers_status;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class VerifyCustomerEmailConfirmDto {
  @IsNotEmpty()
  @IsString()
  @MinLength(6)
  @MaxLength(1024)
  token: string;
}

export class VerifyCustomerPhoneConfirmDto {
  @IsNotEmpty()
  @IsString()
  @MinLength(4)
  @MaxLength(20)
  otp: string;
}

export class UpdateCustomerPortalProfileDto {
  @IsOptional()
  @IsString()
  @Length(2, 150)
  fullName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  phoneCountryCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string | null;

  @IsOptional()
  @IsDateString()
  dateOfBirth?: string | null;

  @IsOptional()
  @IsEnum(sms_staff_gender)
  gender?: sms_staff_gender | null;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;

  @IsOptional()
  @IsEnum(sms_customerPreferences_communicationChannel)
  preferredCommunicationChannel?: sms_customerPreferences_communicationChannel;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  languagePreference?: string;

  @IsOptional()
  @IsUUID('4')
  preferredBranchId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  profilePhotoUrl?: string | null;
}
