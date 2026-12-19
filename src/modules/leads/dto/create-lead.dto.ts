import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { sms_leads_source } from '@prisma/client';

export class CreateLeadDto {
  @IsString()
  @IsNotEmpty({ message: 'Full name is required' })
  @MinLength(2, { message: 'Full name must be at least 2 characters' })
  @MaxLength(150)
  fullName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5)
  phoneCountryCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;

  @IsOptional()
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @MaxLength(150)
  email?: string;

  @IsEnum(sms_leads_source, {
    message:
      'Lead source must be one of: website, social_media, phone, walk_in, referral, other',
  })
  leadSource!: sms_leads_source;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  sourceDetail?: string;

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsUUID('4')
  interestedServiceId?: string;

  @IsOptional()
  @IsUUID('4')
  assignedStaffId?: string;

  @IsOptional()
  @IsBoolean()
  confirmCrossBranchAssignment?: boolean;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class UpdateLeadDto {
  @IsOptional()
  @IsString()
  @MinLength(2, { message: 'Full name must be at least 2 characters' })
  @MaxLength(150)
  fullName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5)
  phoneCountryCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  email?: string | null;

  @IsOptional()
  @IsEnum(sms_leads_source)
  leadSource?: sms_leads_source;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  sourceDetail?: string | null;

  @IsOptional()
  @IsUUID('4')
  branchId?: string | null;

  @IsOptional()
  @IsUUID('4')
  interestedServiceId?: string | null;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}

export class ExternalLeadCaptureDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  organizationSlug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  fullName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5)
  phoneCountryCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  email?: string;

  @IsOptional()
  @IsEnum(sms_leads_source)
  leadSource?: sms_leads_source;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  sourceDetail?: string;

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsUUID('4')
  interestedServiceId?: string;
}

export class LeadCustomerMatchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5)
  phoneCountryCode?: string;

  @IsOptional()
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}
