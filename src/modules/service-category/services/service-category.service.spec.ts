import { Test, TestingModule } from '@nestjs/testing';
import { ServiceCategoryService } from './service-category.service';
import { PrismaService } from '../../../database/prisma.service';
import { StorageService } from '../../../shared/storage/storage.service';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';

describe('ServiceCategoryService', () => {
  let service: ServiceCategoryService;
  let prisma: any;
  let storage: any;

  const mockUser: AuthenticatedUser = {
    id: 'user-uuid-1',
    email: 'owner@glamour.com',
    displayName: 'Elena Owner',
    organizationId: 'org-uuid-1',
    status: 'active',
    roles: ['OWNER'],
  };

  const mockPrisma = {
    sms_serviceCategories: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn(),
    },
    sms_services: {
      count: jest.fn(),
      findMany: jest.fn(),
    },
    sms_branches: {
      findFirst: jest.fn(),
    },
    sms_serviceCategoryBranchSettings: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    sms_serviceCategoryMedia: {
      create: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      aggregate: jest.fn(),
    },
    sms_staffServices: {
      findMany: jest.fn(),
    },
    $transaction: jest.fn((callbacks) => {
      if (Array.isArray(callbacks)) {
        return Promise.all(callbacks);
      }
      return callbacks(mockPrisma);
    }),
  };

  const mockStorage = {
    uploadFile: jest.fn(),
    deleteFile: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ServiceCategoryService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: StorageService, useValue: mockStorage },
      ],
    }).compile();

    service = module.get<ServiceCategoryService>(ServiceCategoryService);
    prisma = module.get(PrismaService);
    storage = module.get(StorageService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('createCategory', () => {
    it('should create top-level category with auto-generated slug', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValueOnce(null); // slug available
      prisma.sms_serviceCategories.aggregate.mockResolvedValueOnce({ _max: { displayOrder: 0 } });
      prisma.sms_serviceCategories.create.mockResolvedValueOnce({
        id: 'cat-1',
        organizationId: 'org-uuid-1',
        name: 'Hair Care',
        slug: 'hair-care',
        displayOrder: 1,
        status: 'active',
      });

      const result = await service.createCategory(
        'org-uuid-1',
        { name: 'Hair Care' },
        mockUser,
      );

      expect(prisma.sms_serviceCategories.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: 'Hair Care',
          slug: 'hair-care',
          displayOrder: 1,
          parentCategoryId: null,
        }),
        include: expect.any(Object),
      });
      expect(result.name).toBe('Hair Care');
    });

    it('should throw ConflictException if slug already exists in organization', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValueOnce({ id: 'existing' });

      await expect(
        service.createCategory('org-uuid-1', { name: 'Hair', slug: 'hair' }, mockUser),
      ).rejects.toThrow(ConflictException);
    });

    it('should allow creating a subcategory under a top-level parent', async () => {
      prisma.sms_serviceCategories.findFirst
        .mockResolvedValueOnce(null) // slug available
        .mockResolvedValueOnce({
          id: 'parent-1',
          organizationId: 'org-uuid-1',
          parentCategoryId: null, // top level
        });
      prisma.sms_serviceCategories.aggregate.mockResolvedValueOnce({ _max: { displayOrder: 2 } });
      prisma.sms_serviceCategories.create.mockResolvedValueOnce({
        id: 'child-1',
        name: 'Cutting',
        parentCategoryId: 'parent-1',
        displayOrder: 3,
      });

      const result = await service.createCategory(
        'org-uuid-1',
        { name: 'Cutting', parentCategoryId: 'parent-1' },
        mockUser,
      );

      expect(result.parentCategoryId).toBe('parent-1');
    });

    it('should throw BadRequestException if attempting to nest under a subcategory (depth > 2)', async () => {
      prisma.sms_serviceCategories.findFirst
        .mockResolvedValueOnce(null) // slug available
        .mockResolvedValueOnce({
          id: 'sub-1',
          organizationId: 'org-uuid-1',
          parentCategoryId: 'grandparent-1', // already a subcategory!
        });

      await expect(
        service.createCategory(
          'org-uuid-1',
          { name: 'Layered Cut', parentCategoryId: 'sub-1' },
          mockUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('deleteCategory', () => {
    it('should hard block deletion if services are attached', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValueOnce({
        id: 'cat-1',
        name: 'Coloring',
      });
      prisma.sms_services.count.mockResolvedValueOnce(4); // 4 services attached

      await expect(
        service.deleteCategory('cat-1', 'org-uuid-1', mockUser),
      ).rejects.toThrow(ConflictException);
    });

    it('should hard block deletion if child subcategories exist', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValueOnce({
        id: 'cat-1',
        name: 'Hair',
      });
      prisma.sms_services.count.mockResolvedValueOnce(0);
      prisma.sms_serviceCategories.count.mockResolvedValueOnce(2); // 2 subcategories

      await expect(
        service.deleteCategory('cat-1', 'org-uuid-1', mockUser),
      ).rejects.toThrow(ConflictException);
    });

    it('should soft delete category if no services or children exist', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValueOnce({
        id: 'cat-1',
        name: 'Hair',
      });
      prisma.sms_services.count.mockResolvedValueOnce(0);
      prisma.sms_serviceCategories.count.mockResolvedValueOnce(0);
      prisma.sms_serviceCategories.update.mockResolvedValueOnce({ id: 'cat-1' });

      const res = await service.deleteCategory('cat-1', 'org-uuid-1', mockUser);
      expect(prisma.sms_serviceCategories.update).toHaveBeenCalledWith({
        where: { id: 'cat-1' },
        data: { deletedAt: expect.any(Date) },
      });
      expect(res.success).toBe(true);
    });
  });

  describe('updateCategoryStatus', () => {
    it('should update status and calculate affected services count on deactivation', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValueOnce({
        id: 'cat-1',
        name: 'Spa',
        children: [{ id: 'child-1' }],
      });
      prisma.sms_serviceCategories.update.mockResolvedValueOnce({
        id: 'cat-1',
        status: 'inactive',
      });
      prisma.sms_services.count.mockResolvedValueOnce(6); // 6 active services

      const res = await service.updateCategoryStatus(
        'cat-1',
        'org-uuid-1',
        'inactive',
        mockUser,
      );

      expect(res.affectedServicesCount).toBe(6);
      expect(res.category.status).toBe('inactive');
    });
  });

  describe('updateBranchSettings', () => {
    it('should return warning when hiding a category with active staff assignments', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValueOnce({
        id: 'cat-1',
        name: 'Spa',
      });
      prisma.sms_branches.findFirst.mockResolvedValueOnce({
        id: 'branch-1',
        name: 'Express Kiosk',
      });
      prisma.sms_serviceCategoryBranchSettings.upsert.mockResolvedValueOnce({
        id: 'set-1',
        categoryId: 'cat-1',
        branchId: 'branch-1',
        isVisible: false,
      });

      // Module 06 staff service relationships
      prisma.sms_services.findMany.mockResolvedValueOnce([
        { id: 'srv-1', name: 'Hot Stone Massage' },
      ]);
      prisma.sms_staffServices.findMany.mockResolvedValueOnce([
        {
          staff: { id: 'staff-1', fullName: 'Maria Stylist' },
          service: { id: 'srv-1', name: 'Hot Stone Massage' },
        },
      ]);

      const res = await service.updateBranchSettings(
        'cat-1',
        'branch-1',
        'org-uuid-1',
        { isVisible: false },
        mockUser,
      );

      expect(res.warning).toBeDefined();
      expect(res.warning.affectedStaffCount).toBe(1);
      expect(res.warning.affectedStaff[0].name).toBe('Maria Stylist');
    });
  });

  describe('getCategoryTree (pagination & backend filters)', () => {
    const makeRawCat = (idx: number, status: 'active' | 'inactive' = 'active') => ({
      id: `cat-${idx}`,
      organizationId: 'org-uuid-1',
      parentCategoryId: null,
      name: `Category ${idx}`,
      slug: `category-${idx}`,
      description: null,
      iconKey: 'scissors',
      displayOrder: idx,
      status,
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { services: 0 },
      services: [],
      serviceCategoryBranchSettings: [],
      serviceCategoryMedia: [],
    });

    it('paginates with default limit 10 and returns pagination metadata', async () => {
      const raw = Array.from({ length: 14 }, (_, idx) => makeRawCat(idx + 1));
      prisma.sms_serviceCategories.findMany.mockResolvedValueOnce(raw);

      const page1 = await service.getCategoryTree('org-uuid-1', {
        includeInactive: true,
      });
      expect(page1.items).toHaveLength(10);
      expect(page1.meta).toEqual({
        total: 14,
        page: 1,
        limit: 10,
        totalPages: 2,
        hasNextPage: true,
        hasPreviousPage: false,
      });

      prisma.sms_serviceCategories.findMany.mockResolvedValueOnce(raw);
      const page2 = await service.getCategoryTree('org-uuid-1', {
        includeInactive: true,
        page: 2,
        limit: 10,
      });
      expect(page2.items).toHaveLength(4);
      expect(page2.meta).toEqual({
        total: 14,
        page: 2,
        limit: 10,
        totalPages: 2,
        hasNextPage: false,
        hasPreviousPage: true,
      });
    });

    it('filters by status and search on the backend before paginating', async () => {
      const raw = [
        makeRawCat(1, 'active'),
        makeRawCat(2, 'inactive'),
        { ...makeRawCat(3, 'inactive'), name: 'Bridal Spa', slug: 'bridal-spa' },
      ];
      prisma.sms_serviceCategories.findMany.mockResolvedValueOnce(raw);

      const res = await service.getCategoryTree('org-uuid-1', {
        includeInactive: true,
        status: 'inactive',
        search: 'bridal',
        page: 1,
        limit: 10,
      });

      expect(res.items).toHaveLength(1);
      expect(res.items[0].name).toBe('Bridal Spa');
      expect(res.meta.total).toBe(1);
    });
  });
});
