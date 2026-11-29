import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class UpdateCategoryMediaDto {
  @IsString()
  @IsOptional()
  @MaxLength(150)
  altText?: string;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Type(() => Number)
  displayOrder?: number;
}
