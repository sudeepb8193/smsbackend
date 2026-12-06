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
 * Explicit non-production test adapters for automated unit/integration testing.
 * Never registered in AddonsModule production providers.
 */
export class InMemoryTestAddonProductAdapter implements AddonProductCatalogPort {
  private readonly products = new Map<string, CatalogProductSummary>();

  constructor(initialProducts: CatalogProductSummary[] = []) {
    for (const product of initialProducts) {
      this.products.set(product.id, product);
    }
  }

  setProduct(product: CatalogProductSummary): void {
    this.products.set(product.id, product);
  }

  clear(): void {
    this.products.clear();
  }

  isAvailable(): boolean {
    return true;
  }

  async searchProducts(
    organizationId: string,
    search: string,
    limit = 20,
  ): Promise<ProductSearchResult> {
    const q = (search || '').trim().toLowerCase();
    const filtered = Array.from(this.products.values())
      .filter((p) => p.organizationId === organizationId && p.status !== 'discontinued')
      .filter((p) => {
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          (p.sku ? p.sku.toLowerCase().includes(q) : false)
        );
      })
      .slice(0, limit);

    return { available: true, items: filtered };
  }

  async getProductById(
    organizationId: string,
    productId: string,
  ): Promise<ProductLookupResult> {
    const found = this.products.get(productId);
    if (!found || found.organizationId !== organizationId) {
      return { available: true, product: null };
    }
    return { available: true, product: found };
  }

  async getProductsByIds(
    organizationId: string,
    productIds: string[],
  ): Promise<Map<string, CatalogProductSummary>> {
    const map = new Map<string, CatalogProductSummary>();
    for (const id of productIds) {
      const found = this.products.get(id);
      if (found && found.organizationId === organizationId) {
        map.set(id, found);
      }
    }
    return map;
  }
}

export class InMemoryTestAddonInventoryAdapter implements AddonInventoryPort {
  private readonly stock = new Map<string, number>();

  private key(orgId: string, branchId: string, productId: string): string {
    return `${orgId}:${branchId}:${productId}`;
  }

  setStock(
    organizationId: string,
    branchId: string,
    productId: string,
    quantity: number,
  ): void {
    this.stock.set(this.key(organizationId, branchId, productId), Math.max(0, quantity));
  }

  deductStock(
    organizationId: string,
    branchId: string,
    productId: string,
    quantity: number,
  ): boolean {
    const k = this.key(organizationId, branchId, productId);
    const current = this.stock.get(k) ?? 0;
    if (current < quantity) return false;
    this.stock.set(k, current - quantity);
    return true;
  }

  isAvailable(): boolean {
    return true;
  }

  async getBranchProductStock(
    organizationId: string,
    branchId: string,
    productId: string,
  ): Promise<BranchProductStockInfo> {
    const qty = this.stock.get(this.key(organizationId, branchId, productId)) ?? 0;
    return {
      branchId,
      productId,
      available: true,
      stockQuantity: qty,
      isOutOfStock: qty <= 0,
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

export class InMemoryTestAddonReferenceCheckAdapter
  implements AddonReferenceCheckPort
{
  private readonly refs = new Map<
    string,
    { appointmentReferenceCount: number; invoiceReferenceCount: number }
  >();

  setReferences(
    organizationId: string,
    addonId: string,
    appointmentReferenceCount: number,
    invoiceReferenceCount: number,
  ): void {
    this.refs.set(`${organizationId}:${addonId}`, {
      appointmentReferenceCount,
      invoiceReferenceCount,
    });
  }

  isAvailable(): boolean {
    return true;
  }

  async checkAddonReferences(
    organizationId: string,
    addonId: string,
  ): Promise<AddonReferenceCheckResult> {
    const entry = this.refs.get(`${organizationId}:${addonId}`) || {
      appointmentReferenceCount: 0,
      invoiceReferenceCount: 0,
    };
    return {
      sourceAvailable: true,
      hasReferences:
        entry.appointmentReferenceCount > 0 || entry.invoiceReferenceCount > 0,
      appointmentReferenceCount: entry.appointmentReferenceCount,
      invoiceReferenceCount: entry.invoiceReferenceCount,
    };
  }
}
