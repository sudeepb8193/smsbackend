import { IsNumber, IsPositive, Max } from 'class-validator';
import { Type } from 'class-transformer';

export class QuickEditPriceDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Price must be a valid number with up to 2 decimal places' })
  @IsPositive({ message: 'Price must be greater than zero' })
  @Max(99999999.99, { message: 'Price cannot exceed 99,999,999.99' })
  basePriceAmount: number;
}
