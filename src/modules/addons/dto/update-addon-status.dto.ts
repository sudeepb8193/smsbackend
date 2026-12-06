import { IsEnum, IsNotEmpty } from 'class-validator';
import { sms_activeInactive } from '@prisma/client';

export class UpdateAddonStatusDto {
  @IsEnum(sms_activeInactive, {
    message: 'status must be active or inactive',
  })
  @IsNotEmpty({ message: 'status is required' })
  status: sms_activeInactive;
}
