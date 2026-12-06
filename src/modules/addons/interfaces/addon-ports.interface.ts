import { sms_commission_type } from '@prisma/client';

export type CatalogProductStatus = 'active' | 'inactive' | 'discontinued';

export interface CatalogProductSummary {
  id: string;
  organizationId: string;
  name: string;
  sku?: string | null;
  status: CatalogProductStatus;
  sellingPriceAmount?: number | null;
}

export interface ProductSearchResult {
  available: boolean;
  items: CatalogProductSummary[];
  reason?: string;
}

export interface ProductLookupResult {
  available: boolean;
  product: CatalogProductSummary | null;
  reason?: string;
}

/**
 * Integration boundary for Module 23 (Product & Product Category).
 * Replaced with the production Module 23 adapter once Module 23 is implemented.
 */
export interface AddonProductCatalogPort {
  isAvailable(): boolean;
  searchProducts(
    organizationId: string,
    search: string,
    limit?: number,
  ): Promise<ProductSearchResult>;
  getProductById(
    organizationId: string,
    productId: string,
  ): Promise<ProductLookupResult>;
  getProductsByIds(
    organizationId: string,
    productIds: string[],
  ): Promise<Map<string, CatalogProductSummary>>;
}

export interface BranchProductStockInfo {
  branchId: string;
  productId: string;
  available: boolean;
  stockQuantity: number | null;
  isOutOfStock: boolean;
  reason?: string;
}

/**
 * Integration boundary for Module 26 (Inventory Management).
 * Replaced with the production Module 26 adapter once Module 26 is implemented.
 */
export interface AddonInventoryPort {
  isAvailable(): boolean;
  getBranchProductStock(
    organizationId: string,
    branchId: string,
    productId: string,
  ): Promise<BranchProductStockInfo>;
  getBranchesProductStock(
    organizationId: string,
    productId: string,
    branchIds: string[],
  ): Promise<Map<string, BranchProductStockInfo>>;
}

export interface AddonReferenceCheckResult {
  sourceAvailable: boolean;
  hasReferences: boolean;
  appointmentReferenceCount: number;
  invoiceReferenceCount: number;
  reason?: string;
}

/**
 * Integration boundary for Module 18 (Appointments) & Module 28 (POS/Billing).
 * Replaced with the production reference checker once Modules 18 and 28 exist.
 */
export interface AddonReferenceCheckPort {
  isAvailable(): boolean;
  checkAddonReferences(
    organizationId: string,
    addonId: string,
  ): Promise<AddonReferenceCheckResult>;
}

export interface EvaluateAddonCommissionInput {
  unitPriceAmount?: number;
  quantity?: number;
  transactionDate?: string | Date;
}

export interface AddonCommissionEvaluationResult {
  addonId: string;
  organizationId: string;
  isCommissionEligible: boolean;
  commissionType: sms_commission_type | null;
  commissionValue: number;
  unitPriceAmount: number;
  quantity: number;
  eligibleAmount: number;
  calculatedCommissionAmount: number;
  calculatedCommissionPaise: string;
  appliedConfig: {
    effectiveFrom: string;
    effectiveTo: string | null;
    transactionDate: string;
    timezone: string;
    isWithinEffectiveWindow: boolean;
  } | null;
  reason?: string;
}
