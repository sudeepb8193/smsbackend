import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { AddressAutocompleteService } from './address-autocomplete.service';

/**
 * Tenant & Customer Portal Address Autocomplete endpoints.
 * Keeps existing /super-admin/organisations/address-* intact while allowing
 * authenticated tenant staff and portal customers to use Google Places autocomplete.
 */
@Controller('address-autocomplete')
@UseGuards(JwtAuthGuard)
export class TenantAddressController {
  constructor(
    private readonly addressAutocompleteService: AddressAutocompleteService,
  ) {}

  @Get('suggestions')
  @HttpCode(HttpStatus.OK)
  async getAddressSuggestions(
    @Query('input') input: string,
    @Query('country') country: string,
    @Query('sessionToken') sessionToken: string,
  ) {
    return this.addressAutocompleteService.getSuggestions(
      input,
      country,
      sessionToken,
    );
  }

  @Get('details')
  @HttpCode(HttpStatus.OK)
  async getAddressDetails(
    @Query('placeId') placeId: string,
    @Query('sessionToken') sessionToken: string,
  ) {
    return this.addressAutocompleteService.getPlaceDetails(
      placeId,
      sessionToken,
    );
  }
}
