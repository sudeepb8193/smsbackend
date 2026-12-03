import { IsBoolean, IsArray, IsUUID, IsOptional } from 'class-validator';

export class UpdateBranchAvailabilityDto {
  @IsBoolean()
  availableEverywhere: boolean;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  availableBranchIds?: string[];
}
