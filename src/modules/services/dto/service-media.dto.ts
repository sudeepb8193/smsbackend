import {
  IsEnum,
  IsString,
  IsOptional,
  MaxLength,
  IsInt,
  Min,
  IsUrl,
  IsArray,
  IsUUID,
} from 'class-validator';
import { Type } from 'class-transformer';
import { sms_serviceMedia_mediaType } from '@prisma/client';

export class UploadServiceMediaDto {
  @IsEnum(sms_serviceMedia_mediaType, { message: 'Media type must be thumbnail or gallery' })
  mediaType: sms_serviceMedia_mediaType;

  @IsOptional()
  @IsString()
  mediaUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  altText?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  displayOrder?: number;
}

export class UpdateServiceMediaDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  altText?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  displayOrder?: number;
}

export class ReorderGalleryDto {
  @IsArray()
  @IsUUID('4', { each: true })
  mediaIds: string[];
}
