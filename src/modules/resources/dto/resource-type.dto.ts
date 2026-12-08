import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_activeInactive, sms_resourceTypes_category } from '@prisma/client';

export class CreateResourceTypeDto {
  @IsString()
  @IsNotEmpty({ message: 'Resource type name is required' })
  @MaxLength(100, { message: 'Resource type name must not exceed 100 characters' })
  name: string;

  @IsEnum(sms_resourceTypes_category, {
    message: 'Category must be one of: room, chair, bed, makeup_station, equipment, other',
  })
  @IsNotEmpty({ message: 'Category is required' })
  category: sms_resourceTypes_category;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Description must not exceed 255 characters' })
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50, { message: 'Icon key must not exceed 50 characters' })
  iconKey?: string;

  @IsOptional()
  @IsEnum(sms_activeInactive)
  status?: sms_activeInactive = sms_activeInactive.active;
}

export class UpdateResourceTypeDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'Resource type name cannot be empty' })
  @MaxLength(100, { message: 'Resource type name must not exceed 100 characters' })
  name?: string;

  @IsOptional()
  @IsEnum(sms_resourceTypes_category, {
    message: 'Category must be one of: room, chair, bed, makeup_station, equipment, other',
  })
  category?: sms_resourceTypes_category;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Description must not exceed 255 characters' })
  description?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50, { message: 'Icon key must not exceed 50 characters' })
  iconKey?: string | null;

  @IsOptional()
  @IsEnum(sms_activeInactive)
  status?: sms_activeInactive;
}

export class UpdateResourceTypeStatusDto {
  @IsEnum(sms_activeInactive, { message: 'Status must be active or inactive' })
  @IsNotEmpty({ message: 'Status is required' })
  status: sms_activeInactive;
}

export class QueryResourceTypeDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(sms_resourceTypes_category)
  category?: sms_resourceTypes_category;

  @IsOptional()
  @IsEnum(sms_activeInactive)
  status?: sms_activeInactive;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;
}
