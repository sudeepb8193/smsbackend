import { IsBoolean, IsInt, IsOptional, Min } from 'class-validator';

export class UpdateBranchCategorySettingsDto {
  @IsBoolean()
  @IsOptional()
  isVisible?: boolean;

  @IsInt()
  @IsOptional()
  @Min(0)
  branchDisplayOrder?: number | null;
}
