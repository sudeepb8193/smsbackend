import {
  IsString,
  IsEmail,
  IsOptional,
  IsEnum,
  IsInt,
  Min,
  IsDateString,
  Length,
  Matches,
} from 'class-validator';
import { BusinessTypeEnum, OrganisationStatusEnum, OperatingModeEnum } from './create-organisation.dto';

export class UpdateOrganisationDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  code?: string;

  @IsEnum(BusinessTypeEnum)
  @IsOptional()
  businessType?: BusinessTypeEnum;

  @IsEnum(OperatingModeEnum)
  @IsOptional()
  operatingMode?: OperatingModeEnum;

  @IsString()
  @IsOptional()
  marketplaceListingStatus?: string;

  @IsString()
  @IsOptional()
  logoUrl?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsEmail()
  @IsOptional()
  email?: string;

  @IsString()
  @IsOptional()
  phone?: string;

  @IsString()
  @IsOptional()
  website?: string;

  @IsString()
  @IsOptional()
  addressLine1?: string;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  state?: string;

  @IsString()
  @IsOptional()
  country?: string;

  @IsString()
  @IsOptional()
  pincode?: string;

  @IsString()
  @IsOptional()
  gstNumber?: string;

  @IsString()
  @IsOptional()
  taxNumber?: string;

  @IsString()
  @IsOptional()
  registrationNumber?: string;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a 3-letter uppercase ISO currency code' })
  currency?: string;

  @IsString()
  @IsOptional()
  timeZone?: string;

  @IsString()
  @IsOptional()
  subscriptionPlan?: string;

  @IsDateString()
  @IsOptional()
  subscriptionStartDate?: string;

  @IsDateString()
  @IsOptional()
  subscriptionEndDate?: string;

  @IsInt()
  @Min(1)
  @IsOptional()
  maxBranches?: number;

  @IsInt()
  @Min(1)
  @IsOptional()
  maxUsers?: number;

  @IsEnum(OrganisationStatusEnum)
  @IsOptional()
  status?: OrganisationStatusEnum;
}
