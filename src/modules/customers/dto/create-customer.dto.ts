import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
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
  ValidateNested,
} from 'class-validator';
import {
  sms_customerAddresses_addressType,
  sms_customerPreferences_communicationChannel,
  sms_customers_registrationSource,
  sms_staff_gender,
} from '@prisma/client';

export class InitialAddressInputDto {
  @IsOptional()
  @IsEnum(sms_customerAddresses_addressType)
  addressType?: sms_customerAddresses_addressType = 'home';

  @IsNotEmpty()
  @IsString()
  @MaxLength(200)
  addressLine1: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine2?: string;

  @IsNotEmpty()
  @IsString()
  @MaxLength(80)
  city: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;

  @IsNotEmpty()
  @IsString()
  @Length(2, 2)
  countryCode: string;
}

export class CreateCustomerDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsNotEmpty({ message: 'Full name is required' })
  @IsString()
  @Length(2, 150)
  fullName: string;

  @IsOptional()
  @IsEmail({}, { message: 'Valid email address is required' })
  @MaxLength(150)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  phoneCountryCode?: string = '+1';

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;

  @IsOptional()
  @IsDateString()
  dateOfBirth?: string;

  @IsOptional()
  @IsEnum(sms_staff_gender)
  gender?: sms_staff_gender;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  profilePhotoUrl?: string;

  @IsOptional()
  @IsEnum(sms_customers_registrationSource)
  registrationSource?: sms_customers_registrationSource = 'walk_in';

  @IsOptional()
  @IsUUID('4')
  registeredBranchId?: string;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean = false;

  @IsOptional()
  @IsEnum(sms_customerPreferences_communicationChannel)
  preferredCommunicationChannel?: sms_customerPreferences_communicationChannel =
    'sms';

  @IsOptional()
  @IsString()
  @MaxLength(10)
  languagePreference?: string = 'en';

  @IsOptional()
  @IsUUID('4')
  preferredBranchId?: string;

  @IsOptional()
  @IsUUID('4')
  preferredStaffId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  allergyNotes?: string;

  @IsOptional()
  @IsBoolean()
  patchTestOnFile?: boolean = false;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => InitialAddressInputDto)
  address?: InitialAddressInputDto;

  @IsOptional()
  @IsBoolean()
  confirmFuzzyDuplicate?: boolean = false;
}

export class QuickAddCustomerDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsNotEmpty({ message: 'Full name is required' })
  @IsString()
  @Length(2, 150)
  fullName: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  phoneCountryCode?: string = '+1';

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;

  @IsOptional()
  @IsEmail({}, { message: 'Valid email address is required' })
  @MaxLength(150)
  email?: string;

  @IsOptional()
  @IsUUID('4')
  registeredBranchId?: string;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean = false;

  @IsOptional()
  @IsBoolean()
  confirmFuzzyDuplicate?: boolean = false;
}
