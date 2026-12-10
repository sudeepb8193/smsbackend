import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../../common/decorators/current-user.decorator';
import { MAX_FILE_SIZE_BYTES } from '../../../shared/storage/storage.constants';
import { RequirePermissions } from '../../role-permission/decorators/require-permission.decorator';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import {
  CreateCustomerAddressDto,
  UpdateCustomerAddressDto,
} from '../dto/customer-subresources.dto';
import { UpdateCustomerPortalProfileDto } from '../dto/update-customer.dto';
import {
  CustomerPortalProfileEndpoint,
  TenantCustomerAccessGuard,
} from '../guards/tenant-customer-access.guard';
import { CustomersService } from '../services/customers.service';

@Controller('customer-portal/profile')
@UseGuards(JwtAuthGuard, TenantCustomerAccessGuard, PermissionsGuard)
@CustomerPortalProfileEndpoint()
export class CustomerPortalProfileController {
  constructor(private readonly customersService: CustomersService) {}

  private extractIp(req: Request): string | undefined {
    return req.ip || req.socket?.remoteAddress;
  }

  @Get()
  @RequirePermissions('customers.customer_view')
  @HttpCode(HttpStatus.OK)
  async getOwnProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.customersService.getPortalProfile(user.organizationId, user.id);
  }

  @Patch()
  @RequirePermissions('customers.customer_update')
  @HttpCode(HttpStatus.OK)
  async updateOwnProfile(
    @Body() dto: UpdateCustomerPortalProfileDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.customersService.updatePortalProfile(
      user.organizationId,
      user.id,
      dto,
      this.extractIp(req),
    );
  }

  @Post('photo')
  @RequirePermissions('customers.customer_update')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_SIZE_BYTES },
    }),
  )
  async uploadOwnPhoto(
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.customersService.uploadPortalPhoto(
      user.organizationId,
      user.id,
      file,
      this.extractIp(req),
    );
  }

  @Post('addresses')
  @RequirePermissions('customers.customer_update')
  @HttpCode(HttpStatus.CREATED)
  async createOwnAddress(
    @Body() dto: CreateCustomerAddressDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.customersService.createPortalAddress(
      user.organizationId,
      user.id,
      dto,
      this.extractIp(req),
    );
  }

  @Patch('addresses/:addressId')
  @RequirePermissions('customers.customer_update')
  @HttpCode(HttpStatus.OK)
  async updateOwnAddress(
    @Param('addressId', ParseUUIDPipe) addressId: string,
    @Body() dto: UpdateCustomerAddressDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.customersService.updatePortalAddress(
      user.organizationId,
      user.id,
      addressId,
      dto,
      this.extractIp(req),
    );
  }

  @Delete('addresses/:addressId')
  @RequirePermissions('customers.customer_update')
  @HttpCode(HttpStatus.OK)
  async deleteOwnAddress(
    @Param('addressId', ParseUUIDPipe) addressId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.customersService.deletePortalAddress(
      user.organizationId,
      user.id,
      addressId,
      this.extractIp(req),
    );
  }
}
