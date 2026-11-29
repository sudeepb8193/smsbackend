import {
  IsString,
  IsOptional,
  MaxLength,
  Matches,
  IsUUID,
  IsEnum,
} from 'class-validator';
import { sms_activeInactive } from '@prisma/client';

export class UpdateServiceCategoryDto {
  @IsString()
  @IsOptional()
  @MaxLength(80)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(90)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'Slug must be URL-safe (lowercase alphanumeric with single hyphens, e.g. "hair-coloring")',
  })
  slug?: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  description?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  iconKey?: string | null;

  @IsUUID()
  @IsOptional()
  parentCategoryId?: string | null;

  @IsEnum(sms_activeInactive)
  @IsOptional()
  status?: sms_activeInactive;
}
