import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MAX_BATCH_MAPPINGS } from '../constants/addon.constants';

export class AddonServiceMappingItemDto {
  @IsUUID('4', { message: 'serviceId must be a valid UUID' })
  @IsNotEmpty({ message: 'serviceId is required' })
  serviceId: string;

  @IsBoolean()
  @IsOptional()
  isRecommended?: boolean = false;
}

export class AddAddonServiceMappingsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'At least one service mapping is required' })
  @ArrayMaxSize(MAX_BATCH_MAPPINGS, {
    message: `Cannot map more than ${MAX_BATCH_MAPPINGS} services in one request`,
  })
  @ValidateNested({ each: true })
  @Type(() => AddonServiceMappingItemDto)
  mappings: AddonServiceMappingItemDto[];
}

export class UpdateAddonServiceMappingDto {
  @IsBoolean({ message: 'isRecommended must be a boolean' })
  @IsNotEmpty()
  isRecommended: boolean;
}

export class QueryEligibleAddonsDto {
  @IsUUID('4', { message: 'serviceId must be a valid UUID' })
  @IsNotEmpty({ message: 'serviceId is required' })
  serviceId: string;

  @IsUUID('4', { message: 'branchId must be a valid UUID' })
  @IsOptional()
  branchId?: string;

  @IsEnum(['online', 'pos'], {
    message: 'channel must be online or pos',
  })
  @IsOptional()
  channel?: 'online' | 'pos';

  @IsString()
  @IsOptional()
  search?: string;
}
