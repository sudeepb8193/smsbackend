import { Injectable } from '@nestjs/common';
import {
  AddonInventoryPort,
  AddonProductCatalogPort,
  AddonReferenceCheckPort,
  AddonReferenceCheckResult,
  BranchProductStockInfo,
  CatalogProductSummary,
  ProductLookupResult,
  ProductSearchResult,
} from '../interfaces/addon-ports.interface';

/**
 * Safe production boundary adapter when Module 23 (Product Management) is not yet deployed.
 * Never returns mock data in production.
 */
@Injectable()
export class UnavailableAddonProductCatalogAdapter implements AddonProductCatalogPort {
  isAvailable(): boolean {
    return false;
  }

  async searchProducts(): Promise<ProductSearchResult> {
    return {
      available: false,
      items: [],
      reason: 'Module 23 Product Catalog is not yet integrated.',
    };
  }

  async getProductById(): Promise<ProductLookupResult> {
    return {
      available: false,
      product: null,
      reason: 'Module 23 Product Catalog is not yet integrated.',
    };
  }

  async getProductsByIds(): Promise<Map<string, CatalogProductSummary>> {
    return new Map();
  }
}

/**
 * Safe production boundary adapter when Module 26 (Inventory Management) is not yet deployed.
 * Clearly marks stock telemetry as unavailable rather than returning fake stock quantities.
 */
@Injectable()
export class UnavailableAddonInventoryAdapter implements AddonInventoryPort {
  isAvailable(): boolean {
    return false;
  }

  async getBranchProductStock(
    _organizationId: string,
    branchId: string,
    productId: string,
  ): Promise<BranchProductStockInfo> {
    return {
      branchId,
      productId,
      available: false,
      stockQuantity: null,
      isOutOfStock: false,
      reason: 'Module 26 Inventory Management is not yet integrated.',
    };
  }

  async getBranchesProductStock(
    organizationId: string,
    productId: string,
    branchIds: string[],
  ): Promise<Map<string, BranchProductStockInfo>> {
    const map = new Map<string, BranchProductStockInfo>();
    for (const branchId of branchIds) {
      map.set(
        branchId,
        await this.getBranchProductStock(organizationId, branchId, productId),
      );
    }
    return map;
  }
}

/**
 * Safe production boundary adapter when Modules 18 & 28 are not yet deployed.
 */
@Injectable()
export class UnavailableAddonReferenceCheckAdapter implements AddonReferenceCheckPort {
  isAvailable(): boolean {
    return false;
  }

  async checkAddonReferences(): Promise<AddonReferenceCheckResult> {
    return {
      sourceAvailable: false,
      hasReferences: false,
      appointmentReferenceCount: 0,
      invoiceReferenceCount: 0,
      reason: 'Modules 18 & 28 reference tables are not yet integrated.',
    };
  }
}
