import {
  IsUUID,
  IsNotEmpty,
  IsInt,
  IsPositive,
  IsEnum,
  IsOptional,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_serviceRequiredResources_requirementLevel } from '@prisma/client';

export class AddRequiredResourceDto {
  @IsUUID('4', { message: 'Valid resource type ID is required' })
  @IsNotEmpty()
  resourceTypeId: string;

  @Type(() => Number)
  @IsInt({ message: 'Quantity required must be a whole number' })
  @IsPositive({ message: 'Quantity required must be positive' })
  @Min(1)
  @Max(1000, { message: 'Quantity required cannot exceed 1,000' })
  @IsOptional()
  quantityRequired?: number = 1;

  @IsEnum(sms_serviceRequiredResources_requirementLevel)
  @IsOptional()
  requirementLevel?: sms_serviceRequiredResources_requirementLevel =
    sms_serviceRequiredResources_requirementLevel.required;
}

export class UpdateRequiredResourceDto {
  @Type(() => Number)
  @IsInt({ message: 'Quantity required must be a whole number' })
  @IsPositive({ message: 'Quantity required must be positive' })
  @Min(1)
  @Max(1000, { message: 'Quantity required cannot exceed 1,000' })
  @IsOptional()
  quantityRequired?: number;

  @IsEnum(sms_serviceRequiredResources_requirementLevel)
  @IsOptional()
  requirementLevel?: sms_serviceRequiredResources_requirementLevel;
}
