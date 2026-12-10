import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  sms_customerAddresses_addressType,
  sms_customerNotes_visibility,
  sms_customerPreferences_communicationChannel,
} from '@prisma/client';

export class CreateCustomerAddressDto {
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

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean = false;
}

export class UpdateCustomerAddressDto {
  @IsOptional()
  @IsEnum(sms_customerAddresses_addressType)
  addressType?: sms_customerAddresses_addressType;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine1?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine2?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  state?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string | null;

  @IsOptional()
  @IsString()
  @Length(2, 2)
  countryCode?: string;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class UpsertCustomerPreferencesDto {
  @IsOptional()
  @IsUUID('4')
  preferredBranchId?: string | null;

  @IsOptional()
  @IsUUID('4')
  preferredStaffId?: string | null;

  @IsOptional()
  @IsEnum(sms_customerPreferences_communicationChannel)
  preferredCommunicationChannel?: sms_customerPreferences_communicationChannel;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  languagePreference?: string;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  marketingOptInSource?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  allergyNotes?: string | null;

  @IsOptional()
  @IsBoolean()
  patchTestOnFile?: boolean;
}

export class CreateCustomerNoteDto {
  @IsNotEmpty()
  @IsString()
  @Length(1, 2000)
  noteText: string;

  @IsOptional()
  @IsEnum(sms_customerNotes_visibility)
  visibility?: sms_customerNotes_visibility = 'all_staff';
}

export class AddCustomerTagDto {
  @IsNotEmpty()
  @IsString()
  @Length(1, 50)
  tagName: string;

  @IsOptional()
  @IsString()
  @Matches(/^#[0-9A-Fa-f]{6}$/, {
    message: 'tagColor must be a 6-digit hex color such as #8A4A52',
  })
  tagColor?: string;
}
