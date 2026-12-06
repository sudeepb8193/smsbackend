import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MAX_BATCH_BRANCH_UPDATES } from '../constants/addon.constants';

export class AddonBranchAvailabilityRuleDto {
  @IsUUID('4', { message: 'branchId must be a valid UUID' })
  @IsNotEmpty()
  branchId: string;

  @IsBoolean()
  isAvailable: boolean;

  @IsBoolean()
  @IsOptional()
  autoSyncWithStock?: boolean;
}

export class UpdateAddonBranchAvailabilityDto {
  @IsBoolean()
  @IsOptional()
  availableEverywhere?: boolean;

  @IsArray()
  @ArrayMaxSize(MAX_BATCH_BRANCH_UPDATES)
  @ValidateNested({ each: true })
  @Type(() => AddonBranchAvailabilityRuleDto)
  @IsOptional()
  branches?: AddonBranchAvailabilityRuleDto[];
}
