import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class AvailabilityAddonInputDto {
  @IsUUID()
  addonId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  quantity?: number = 1;
}

export class AvailabilityServiceItemDto {
  @IsUUID()
  serviceId!: string;

  @IsOptional()
  @IsUUID()
  staffId?: string;

  @IsOptional()
  @IsUUID()
  preferredResourceId?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AvailabilityAddonInputDto)
  addons?: AvailabilityAddonInputDto[];
}

export class CheckAvailabilitySlotsDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  @IsNotEmpty()
  branchId!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'date must be formatted as YYYY-MM-DD',
  })
  date!: string;

  @IsOptional()
  @IsIn(['staff_desk', 'online_portal'])
  channel?: 'staff_desk' | 'online_portal' = 'staff_desk';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(60)
  slotIntervalMinutes?: number = 15;

  @IsOptional()
  @IsUUID()
  excludeAppointmentId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AvailabilityServiceItemDto)
  services!: AvailabilityServiceItemDto[];
}

export class BookingContextCustomersQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(25)
  limit?: number;
}

export class BookingContextServicesQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  branchId!: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(['staff_desk', 'online_portal'])
  channel?: 'staff_desk' | 'online_portal' = 'staff_desk';

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(25)
  limit?: number;
}

export class BookingContextStaffQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  branchId!: string;

  @IsUUID()
  serviceId!: string;
}

export class BookingContextAddonsQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  branchId!: string;

  @IsUUID()
  serviceId!: string;

  @IsOptional()
  @IsIn(['staff_desk', 'online_portal'])
  channel?: 'staff_desk' | 'online_portal' = 'staff_desk';

  @IsOptional()
  @IsString()
  search?: string;
}

export class BookingContextResourcesQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  branchId!: string;

  @IsUUID()
  serviceId!: string;
}
