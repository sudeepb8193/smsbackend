import {
  IsEnum,
  IsOptional,
  IsUUID,
  ValidateIf,
} from 'class-validator';
import { sms_customerFavorites_type } from '@prisma/client';

export class AddFavoriteDto {
  @IsEnum(sms_customerFavorites_type)
  favoriteType!: sms_customerFavorites_type;

  @ValidateIf((o: AddFavoriteDto) => o.favoriteType === sms_customerFavorites_type.service)
  @IsUUID('4', { message: 'serviceId must be a valid UUID when favoriteType is service' })
  serviceId?: string;

  @ValidateIf((o: AddFavoriteDto) => o.favoriteType === sms_customerFavorites_type.staff)
  @IsUUID('4', { message: 'staffId must be a valid UUID when favoriteType is staff' })
  staffId?: string;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;
}
