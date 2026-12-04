import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsUUID,
  Max,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PackageCompositionItemDto } from './create-package.dto';

export class ReplacePackageCompositionDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'A package must contain at least one service' })
  @ArrayMaxSize(100, { message: 'A package cannot contain more than 100 services' })
  @ValidateNested({ each: true })
  @Type(() => PackageCompositionItemDto)
  items: PackageCompositionItemDto[];
}

export class AddPackageItemDto extends PackageCompositionItemDto {}

export class UpdatePackageItemDto {
  @ValidateIf((o) => o.quantityIncluded !== null && o.quantityIncluded !== undefined)
  @Type(() => Number)
  @IsInt({ message: 'quantityIncluded must be a positive integer or null' })
  @IsPositive({ message: 'quantityIncluded must be greater than zero' })
  @Max(1000, { message: 'quantityIncluded cannot exceed 1000' })
  @IsOptional()
  quantityIncluded?: number | null;
}

export class BranchAvailabilityRuleDto {
  @IsUUID('4', { message: 'branchId must be a valid UUID' })
  @IsNotEmpty()
  branchId: string;

  @IsBoolean()
  isAvailable: boolean;
}

export class UpdatePackageBranchAvailabilityDto {
  @IsBoolean()
  @IsOptional()
  availableEverywhere?: boolean;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => BranchAvailabilityRuleDto)
  @IsOptional()
  branches?: BranchAvailabilityRuleDto[];
}
