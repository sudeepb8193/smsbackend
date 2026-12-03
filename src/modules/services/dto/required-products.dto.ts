import {
  IsUUID,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  MaxLength,
  Max,
  IsBoolean,
  IsOptional,
} from 'class-validator';
import { Type } from 'class-transformer';

export class AddRequiredProductDto {
  @IsUUID('4', { message: 'Valid product ID is required' })
  @IsNotEmpty()
  productId: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Quantity must be a valid number with up to 2 decimal places' })
  @IsPositive({ message: 'Quantity per service must be greater than zero' })
  @Max(999999.99, { message: 'Quantity per service cannot exceed 999,999.99' })
  quantityPerService: number;

  @IsString()
  @IsNotEmpty({ message: 'Unit is required' })
  @MaxLength(20)
  unit: string;

  @IsBoolean()
  @IsOptional()
  isMandatory?: boolean = true;
}

export class UpdateRequiredProductDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Quantity must be a valid number with up to 2 decimal places' })
  @IsPositive({ message: 'Quantity per service must be greater than zero' })
  @Max(999999.99, { message: 'Quantity per service cannot exceed 999,999.99' })
  @IsOptional()
  quantityPerService?: number;

  @IsString()
  @MaxLength(20)
  @IsOptional()
  unit?: string;

  @IsBoolean()
  @IsOptional()
  isMandatory?: boolean;
}
