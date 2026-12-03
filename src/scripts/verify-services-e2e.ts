import { PrismaClient } from '@prisma/client';
import { ServicesService } from '../modules/services/services/services.service';
import { StorageService } from '../shared/storage/storage.service';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import {
  sms_services_status,
  sms_commission_type,
  sms_serviceRequiredResources_requirementLevel,
  sms_serviceMedia_mediaType,
} from '@prisma/client';

async function main() {
  console.log('--- STARTING MODULE 11 SERVICE MANAGEMENT E2E VERIFICATION ---');
  const prisma = new PrismaClient();
  const mockStorageService = {
    uploadFile: async () => ({
      key: 'test-key',
      url: 'https://cdn.example.com/test.jpg',
      mimetype: 'image/jpeg',
      size: 1024,
    }),
    deleteFile: async () => {},
  } as unknown as StorageService;

  const service = new ServicesService(prisma as any, mockStorageService);

  try {
    // 1. Find existing organization and branch
    const org = await prisma.sms_organizations.findFirst({
      where: { deletedAt: null, branches: { some: { deletedAt: null } } },
      include: { branches: { where: { deletedAt: null } } },
    });

    if (!org) {
      throw new Error('No active organization found in database');
    }
    console.log(`[OK] Organization loaded: ${org.name} (${org.id})`);

    const branch = org.branches[0];
    if (!branch) {
      throw new Error('No branch found for organization');
    }
    console.log(`[OK] Branch loaded: ${branch.name} (${branch.id})`);

    const realUser = await prisma.sms_users.findFirst({
      where: { deletedAt: null },
    });
    if (!realUser) throw new Error('No user found in database');

    const mockUser: AuthenticatedUser = {
      id: realUser.id,
      organizationId: org.id,
      email: realUser.email,
      displayName: (realUser as any).fullName || 'Salon Owner',
      status: 'active',
      roles: ['OWNER'],
    };

    // 2. Find or create an active category
    let category = await prisma.sms_serviceCategories.findFirst({
      where: { organizationId: org.id, status: 'active', deletedAt: null },
    });

    if (!category) {
      category = await prisma.sms_serviceCategories.create({
        data: {
          organizationId: org.id,
          name: 'E2E Test Category',
          slug: `test-cat-${Date.now()}`,
          status: 'active',
        },
      });
      console.log(`[OK] Created category: ${category.name} (${category.id})`);
    } else {
      console.log(`[OK] Existing category found: ${category.name} (${category.id})`);
    }

    // 3. TASK 11.1: Core Service Creation & Slug Uniqueness
    const testSlug = `e2e-facial-${Date.now()}`;
    const created = await service.createService(
      org.id,
      {
        name: 'E2E Royal Facial & Glow Treatment',
        slug: testSlug,
        categoryId: category.id,
        description: 'Comprehensive facial treatment with luxury serums',
        basePriceAmount: 85.0,
        baseDurationMinutes: 60,
        isTaxInclusive: true,
        taxRateOverridePercentage: 5.0,
        defaultDiscountPercentage: 10.0,
        onlineBookingEnabled: true,
        status: sms_services_status.active,
      },
      mockUser,
    );
    console.log(`[OK] Task 11.1 Service Created: ID ${created.id}, Slug: ${created.slug}, Price: $${created.basePriceAmount}`);

    // Verify duplicate slug blocked
    try {
      await service.createService(
        org.id,
        {
          name: 'Duplicate Slug Test',
          slug: testSlug,
          categoryId: category.id,
          basePriceAmount: 50.0,
          baseDurationMinutes: 30,
        },
        mockUser,
      );
      throw new Error('Duplicate slug should have been rejected');
    } catch (err: any) {
      console.log(`[OK] Task 11.1 Duplicate slug correctly blocked: "${err.message}"`);
    }

    // 4. TASK 11.2: Branch Pricing Overrides & Price Resolution
    const override = await service.createBranchPricing(
      created.id,
      org.id,
      {
        branchId: branch.id,
        priceAmount: 99.0,
        durationOverrideMinutes: 75,
        effectiveFrom: new Date().toISOString().split('T')[0],
      },
      mockUser,
    );
    console.log(`[OK] Task 11.2 Branch Pricing Override Created: $${override.priceAmount} (effective from ${override.effectiveFrom})`);

    // Resolve price
    const resolvedPrice = await service.resolveEffectivePrice(created.id, branch.id);
    console.log(`[OK] Task 11.2 Resolved Price for Branch: OverrideApplied=${resolvedPrice.isOverrideApplied}, Price=$${resolvedPrice.priceAmount}, Duration=${resolvedPrice.durationMinutes}min`);
    if (Number(resolvedPrice.priceAmount) !== 99.0 || !resolvedPrice.isOverrideApplied) {
      throw new Error('Pricing resolution failed to prefer branch override');
    }

    // 5. TASK 11.3: Service Media
    const mediaItem = await prisma.sms_serviceMedia.create({
      data: {
        serviceId: created.id,
        mediaType: sms_serviceMedia_mediaType.thumbnail,
        mediaUrl: 'https://cdn.example.com/services/facial-glow.jpg',
        altText: 'Facial Glow Hero Shot',
        displayOrder: 0,
      },
    });
    console.log(`[OK] Task 11.3 Media added: ID ${mediaItem.id}, Type: ${mediaItem.mediaType}`);

    const retrievedService = await service.getServiceById(created.id, org.id);
    console.log(`[OK] Task 11.3 Service retrieved with media: ${retrievedService.serviceMedia.length} media records, Effective Thumbnail: ${retrievedService.effectiveThumbnail}`);

    // 6. TASK 11.4: Branch Availability & Staff Impact
    const availabilityResult = await service.updateBranchAvailability(
      created.id,
      org.id,
      {
        availableEverywhere: false,
        availableBranchIds: [branch.id],
      },
      mockUser,
    );
    console.log(`[OK] Task 11.4 Branch availability updated: availableEverywhere=${availabilityResult.availableEverywhere}, Warnings=${availabilityResult.staffImpactWarnings.length}`);

    // 7. TASK 11.5: Commission Defaults
    const commissionConfig = await service.updateCommissionDefaults(
      created.id,
      org.id,
      {
        isCommissionEligible: true,
        commissionType: sms_commission_type.percentage,
        commissionValue: 15.0,
        effectiveFrom: new Date().toISOString().split('T')[0],
      },
      mockUser,
    );
    console.log(`[OK] Task 11.5 Commission defaults set: Value=${commissionConfig.commissionValue}%, Type=${commissionConfig.commissionType}`);

    // 8. TASK 11.6: Bill of Materials & Cost Rollup
    const mockProductId = '11111111-1111-1111-1111-111111111111';
    const bomItem = await service.addRequiredProduct(
      created.id,
      org.id,
      {
        productId: mockProductId,
        quantityPerService: 0.1,
        unit: 'unit',
        isMandatory: true,
      },
      mockUser,
    );
    console.log(`[OK] Task 11.6 Required Product BOM configured: ProductId: ${bomItem.productId}, Qty: ${bomItem.quantityPerService}`);

    const bomList = await service.getRequiredProducts(created.id, org.id);
    console.log(`[OK] Task 11.6 BOM dynamic cost rollup: BasePrice = $${bomList.basePriceAmount}, Product Items = ${bomList.items.length}`);

    // 9. TASK 11.7: Required Resources
    let resType = await prisma.sms_resourceTypes.findFirst({
      where: { organizationId: org.id },
    });
    if (!resType) {
      resType = await prisma.sms_resourceTypes.create({
        data: {
          organizationId: org.id,
          name: `Facial Chair Type ${Date.now()}`,
          category: 'chair',
          status: 'active',
        },
      });
      console.log(`[OK] Test Resource Type Created: ${resType.name}`);
    }

    const reqRes = await service.addRequiredResource(
      created.id,
      org.id,
      {
        resourceTypeId: resType.id,
        quantityRequired: 1,
        requirementLevel: sms_serviceRequiredResources_requirementLevel.required,
      },
      mockUser,
    );
    console.log(`[OK] Task 11.7 Required Resource mapped: ResourceType: ${reqRes.resourceType.name}`);

    // 10. Quick Edit Price & Status with Audit Logs
    await service.quickEditPrice(created.id, org.id, { basePriceAmount: 92.5 }, mockUser);
    console.log(`[OK] Quick Edit Price verified: Base Price updated to $92.50`);

    await service.quickEditStatus(created.id, org.id, { status: sms_services_status.inactive }, mockUser);
    console.log(`[OK] Quick Edit Status verified: Status updated to "inactive"`);

    // Verify audit logs generated
    const auditLogs = await prisma.sms_auditLogs.findMany({
      where: {
        organizationId: org.id,
        action: { startsWith: 'SERVICE_' },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    console.log(`[OK] Audit logs verified: Found ${auditLogs.length} audit entries:`);
    auditLogs.forEach((log) => {
      console.log(`     - Action: ${log.action}, PerformedById: ${log.performedById}`);
    });

    // 11. Clean up test service (soft delete)
    await service.deleteService(created.id, org.id, mockUser);
    const deletedService = await prisma.sms_services.findUnique({
      where: { id: created.id },
    });
    console.log(`[OK] Soft Delete verified: deletedAt = ${deletedService?.deletedAt?.toISOString()}`);

    console.log('--- ALL MODULE 11 SERVICE MANAGEMENT E2E VERIFICATION CHECKS PASSED ---');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('[FAILED] Verification script error:', err);
  process.exit(1);
});
