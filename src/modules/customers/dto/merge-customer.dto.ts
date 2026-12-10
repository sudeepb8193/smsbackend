import { Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class MergeFieldChoicesDto {
  @IsOptional()
  @IsIn(['surviving', 'merged'])
  fullName?: 'surviving' | 'merged' = 'surviving';

  @IsOptional()
  @IsIn(['surviving', 'merged'])
  email?: 'surviving' | 'merged' = 'surviving';

  @IsOptional()
  @IsIn(['surviving', 'merged'])
  phone?: 'surviving' | 'merged' = 'surviving';

  @IsOptional()
  @IsIn(['surviving', 'merged'])
  dateOfBirth?: 'surviving' | 'merged' = 'surviving';

  @IsOptional()
  @IsIn(['surviving', 'merged'])
  gender?: 'surviving' | 'merged' = 'surviving';

  @IsOptional()
  @IsIn(['surviving', 'merged'])
  registeredBranchId?: 'surviving' | 'merged' = 'surviving';

  @IsOptional()
  @IsIn(['keep_surviving', 'take_merged', 'combine'])
  allergyStrategy?: 'keep_surviving' | 'take_merged' | 'combine' = 'combine';

  @IsOptional()
  @IsIn(['keep_surviving', 'take_merged'])
  marketingConsentChoice?: 'keep_surviving' | 'take_merged' = 'keep_surviving';
}

export class MergeCustomersDto {
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsNotEmpty()
  @IsUUID('4')
  survivingCustomerId: string;

  @IsNotEmpty()
  @IsUUID('4')
  mergedCustomerId: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => MergeFieldChoicesDto)
  fieldChoices?: MergeFieldChoicesDto;
}
