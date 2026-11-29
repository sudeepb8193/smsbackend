import { IsEnum, IsNotEmpty } from 'class-validator';
import { sms_activeInactive } from '@prisma/client';

export class UpdateCategoryStatusDto {
  @IsEnum(sms_activeInactive)
  @IsNotEmpty()
  status: sms_activeInactive;
}
