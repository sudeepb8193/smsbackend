import { IsEnum } from 'class-validator';
import { sms_services_status } from '@prisma/client';

export class QuickEditStatusDto {
  @IsEnum(sms_services_status, { message: 'Status must be active, inactive, or discontinued' })
  status: sms_services_status;
}
