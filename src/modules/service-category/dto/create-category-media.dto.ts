import { IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { sms_serviceCategoryMedia_mediaType } from '@prisma/client';

export class CreateCategoryMediaDto {
  @IsEnum(sms_serviceCategoryMedia_mediaType)
  @IsNotEmpty()
  mediaType: sms_serviceCategoryMedia_mediaType;

  @IsString()
  @IsOptional()
  @MaxLength(150)
  altText?: string;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Type(() => Number)
  displayOrder?: number;

  @IsString()
  @IsOptional()
  mediaUrl?: string;
}
