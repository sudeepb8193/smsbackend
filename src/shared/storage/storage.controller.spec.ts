import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import * as supertest from 'supertest';
const request = (supertest as any).default || supertest;
import { Readable } from 'stream';

jest.mock('../../auth/guards/jwt-auth.guard', () => ({
  JwtAuthGuard: class MockJwtAuthGuard {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest();
      const authHeader: string = req.headers?.authorization || '';
      if (!authHeader.startsWith('Bearer ')) {
        throw new UnauthorizedException('Missing authentication token');
      }
      const token = authHeader.slice('Bearer '.length).trim();
      const users = (MockJwtAuthGuard as any).tokenMap || {};
      if (token === 'expired-jwt') {
        throw new UnauthorizedException('JWT token has expired');
      }
      if (token === 'invalid-jwt' || !users[token]) {
        throw new UnauthorizedException('Invalid authentication token');
      }
      if (users[token].status !== 'active') {
        throw new UnauthorizedException('Account is inactive or deleted');
      }
      req.user = users[token];
      return true;
    }
  },
}));

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PrismaService } from '../../database/prisma.service';
import { EffectivePermissionResolverService } from '../../modules/role-permission/services/effective-permission-resolver.service';
import { StorageController } from './storage.controller';
import { StorageService } from './storage.service';
import { StorageAccessService } from './services/storage-access.service';
import { StorageAccessGuard } from './guards/storage-access.guard';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const BRANCH_A1 = 'aaaa1111-1111-4111-8111-111111111111';
const BRANCH_A2 = 'aaaa2222-2222-4222-8222-222222222222';

const TOKEN_USERS: Record<string, any> = {
  'owner-org-a': {
    id: 'user-owner-a',
    email: 'ownerA@example.com',
    organizationId: ORG_A,
    status: 'active',
    roles: ['OWNER'],
  },
  'owner-org-b': {
    id: 'user-owner-b',
    email: 'ownerB@example.com',
    organizationId: ORG_B,
    status: 'active',
    roles: ['OWNER'],
  },
  'branch-mgr-a1': {
    id: 'user-bm-a1',
    email: 'bmA1@example.com',
    organizationId: ORG_A,
    status: 'active',
    roles: ['BRANCH_MANAGER'],
  },
  'accountant-org-a': {
    id: 'user-acc-a',
    email: 'accA@example.com',
    organizationId: ORG_A,
    status: 'active',
    roles: ['ACCOUNTANT'],
  },
  'customer-org-a': {
    id: 'user-cust-a',
    email: 'custA@example.com',
    organizationId: ORG_A,
    status: 'active',
    roles: ['CUSTOMER'],
  },
  'super-admin': {
    id: 'user-sa',
    email: 'sa@example.com',
    organizationId: null,
    status: 'active',
    roles: ['SUPER_ADMIN'],
  },
  'inactive-owner': {
    id: 'user-inactive',
    email: 'inactive@example.com',
    organizationId: ORG_A,
    status: 'deactivated',
    roles: ['OWNER'],
  },
  'no-org-user': {
    id: 'user-noorg',
    email: 'noorg@example.com',
    organizationId: null,
    status: 'active',
    roles: ['OWNER'],
  },
};

const PERMISSIONS_BY_USER: Record<string, Set<string>> = {
  'user-owner-a': new Set([
    'organizations.view',
    'organizations.create',
    'organizations.edit',
    'organizations.delete',
    'branches.view',
    'branches.create',
    'branches.edit',
    'branches.delete',
    'staff.view',
    'staff.create',
    'staff.update',
    'staff_document.upload',
    'staff_document.download',
    'staff_document.delete',
  ]),
  'user-owner-b': new Set([
    'organizations.view',
    'organizations.create',
    'organizations.edit',
    'organizations.delete',
    'branches.view',
    'branches.create',
    'branches.edit',
    'branches.delete',
    'staff.view',
    'staff.create',
    'staff.update',
    'staff_document.upload',
    'staff_document.download',
    'staff_document.delete',
  ]),
  'user-bm-a1': new Set([
    'branches.view',
    'branches.edit',
    'staff.view',
    'staff.create',
    'staff.update',
    'staff_document.upload',
    'staff_document.view',
    'staff_document.delete',
  ]),
  'user-acc-a': new Set(['invoices.view', 'payments.view']),
  'user-cust-a': new Set(['appointments.view']),
  'user-noorg': new Set(['organizations.view']),
};

const VALID_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

describe('StorageController Security Integration (Mocked S3 & Prisma)', () => {
  let app: INestApplication;
  let storageService: StorageService;
  let mockS3Send: jest.Mock;
  let mockPrisma: any;

  beforeAll(async () => {
    (JwtAuthGuard as any).tokenMap = TOKEN_USERS;

    mockPrisma = {
      sms_branches: {
        findFirst: jest.fn(({ where }) => {
          if (where.id === BRANCH_A1 && where.organizationId === ORG_A) {
            return Promise.resolve({ id: BRANCH_A1 });
          }
          if (where.id === BRANCH_A2 && where.organizationId === ORG_A) {
            return Promise.resolve({ id: BRANCH_A2 });
          }
          return Promise.resolve(null);
        }),
      },
      sms_organizations: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_organizationTaxProfiles: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_staff: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_staffDocuments: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_staffLeaveRequests: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_staffQualifications: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_serviceMedia: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_serviceCategoryMedia: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_servicePackages: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_addons: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_customers: { findFirst: jest.fn().mockResolvedValue(null) },
      sms_users: { findFirst: jest.fn().mockResolvedValue(null) },
    };

    const mockPermissionResolver = {
      can: jest.fn(
        async (
          userId: string,
          _orgId: string,
          perm: string,
          branchId?: string,
        ) => {
          const userPerms = PERMISSIONS_BY_USER[userId] || new Set();
          if (!userPerms.has(perm)) {
            return { authorized: false, reason: `Missing ${perm}` };
          }
          // Restrict branch manager to BRANCH_A1 only
          if (userId === 'user-bm-a1' && branchId && branchId !== BRANCH_A1) {
            return { authorized: false, reason: 'Branch access restricted' };
          }
          return { authorized: true, effectiveScope: 'all_branches' };
        },
      ),
    };

    const mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'B2_BUCKET_NAME') return 'qa-mock-bucket';
        if (key === 'B2_KEY_ID') return 'mock-key-id';
        if (key === 'B2_APPLICATION_KEY') return 'mock-secret-key';
        if (key === 'B2_REGION') return 'us-west-004';
        if (key === 'B2_ENDPOINT') return 'https://mock-s3.local';
        if (key === 'NODE_ENV') return 'test';
        return null;
      }),
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [StorageController],
      providers: [
        StorageService,
        StorageAccessService,
        StorageAccessGuard,
        { provide: ConfigService, useValue: mockConfigService },
        { provide: PrismaService, useValue: mockPrisma },
        {
          provide: EffectivePermissionResolverService,
          useValue: mockPermissionResolver,
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    storageService = moduleFixture.get<StorageService>(StorageService);
    mockS3Send = jest.fn().mockResolvedValue({});
    (storageService as any).s3Client = { send: mockS3Send };
  });

  afterEach(() => {
    mockS3Send.mockReset().mockResolvedValue({});
  });

  afterAll(async () => {
    await app.close();
  });

  // 1-3: Unauthenticated upload / get / delete
  it('1. rejects unauthenticated POST /storage/upload with 401', async () => {
    const res = await request(app.getHttpServer())
      .post('/storage/upload')
      .attach('file', VALID_PNG_BUFFER, {
        filename: 'logo.png',
        contentType: 'image/png',
      });
    expect(res.status).toBe(401);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('2. rejects unauthenticated GET /storage/file with 401', async () => {
    const res = await request(app.getHttpServer()).get(
      `/storage/file?key=orgs/${ORG_A}/organizations/2026/04/logo.png`,
    );
    expect(res.status).toBe(401);
  });

  it('3. rejects unauthenticated DELETE /storage with 401', async () => {
    const res = await request(app.getHttpServer())
      .delete('/storage')
      .send({ key: `orgs/${ORG_A}/organizations/2026/04/logo.png` });
    expect(res.status).toBe(401);
  });

  // 4-6: Authorized upload / get / delete
  it('4. allows authorized OWNER upload and generates tenant-scoped key', async () => {
    const res = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer owner-org-a')
      .field('folder', 'organizations')
      .attach('file', VALID_PNG_BUFFER, {
        filename: 'brand.png',
        contentType: 'image/png',
      });

    expect(res.status).toBe(200);
    expect(res.body.key).toMatch(new RegExp(`^orgs/${ORG_A}/organizations/`));
    expect(mockS3Send).toHaveBeenCalledTimes(1);
  });

  it('5. allows authorized same-organization GET /storage/file', async () => {
    mockS3Send.mockResolvedValueOnce({
      Body: Readable.from(VALID_PNG_BUFFER),
      ContentType: 'image/png',
      ContentLength: VALID_PNG_BUFFER.length,
    });

    const res = await request(app.getHttpServer())
      .get(`/storage/file?key=orgs/${ORG_A}/organizations/2026/04/logo.png`)
      .set('Authorization', 'Bearer owner-org-a');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
  });

  it('6. allows authorized same-organization DELETE /storage', async () => {
    const res = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer owner-org-a')
      .send({ key: `orgs/${ORG_A}/organizations/2026/04/logo.png` });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockS3Send).toHaveBeenCalledTimes(1);
  });

  // 7-8: Unauthorized role upload / delete
  it('7. rejects unauthorized role (CUSTOMER & ACCOUNTANT) upload with 403 before S3', async () => {
    const custRes = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer customer-org-a')
      .field('folder', 'organizations')
      .attach('file', VALID_PNG_BUFFER, {
        filename: 'logo.png',
        contentType: 'image/png',
      });
    expect(custRes.status).toBe(403);

    const accRes = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer accountant-org-a')
      .field('folder', 'organizations')
      .attach('file', VALID_PNG_BUFFER, {
        filename: 'logo.png',
        contentType: 'image/png',
      });
    expect(accRes.status).toBe(403);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('8. rejects unauthorized role (ACCOUNTANT & CUSTOMER) DELETE /storage with 403', async () => {
    const res = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer accountant-org-a')
      .send({ key: `orgs/${ORG_A}/organizations/2026/04/logo.png` });
    expect(res.status).toBe(403);

    const custDel = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer customer-org-a')
      .send({ key: `orgs/${ORG_A}/organizations/2026/04/logo.png` });
    expect(custDel.status).toBe(403);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  // 9-10: Cross-organization read / delete
  it('9. blocks Org A user from reading Org B file (403)', async () => {
    const res = await request(app.getHttpServer())
      .get(`/storage/file?key=orgs/${ORG_B}/organization-tax/2026/04/tax.pdf`)
      .set('Authorization', 'Bearer owner-org-a');
    expect(res.status).toBe(403);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('10. blocks Org A user from deleting Org B file (403)', async () => {
    const res = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer owner-org-a')
      .send({ key: `orgs/${ORG_B}/organizations/2026/04/logo.png` });
    expect(res.status).toBe(403);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  // 11: Branch isolation attempt
  it('11. blocks restricted branch user from reading/uploading/deleting another branch file', async () => {
    const uploadRes = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer branch-mgr-a1')
      .field('folder', 'staff')
      .field('branchId', BRANCH_A2)
      .attach('file', VALID_PNG_BUFFER, {
        filename: 'staff.png',
        contentType: 'image/png',
      });
    expect(uploadRes.status).toBe(403);

    const readRes = await request(app.getHttpServer())
      .get(`/storage/file?key=orgs/${ORG_A}/branches/${BRANCH_A2}/staff/2026/04/id.png`)
      .set('Authorization', 'Bearer branch-mgr-a1');
    expect(readRes.status).toBe(403);

    const delRes = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer branch-mgr-a1')
      .send({ key: `orgs/${ORG_A}/branches/${BRANCH_A2}/staff/2026/04/id.png` });
    expect(delRes.status).toBe(403);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  // 12-13: Invalid key & path traversal attempt
  it('12. rejects invalid / empty storage keys with 400', async () => {
    const readRes = await request(app.getHttpServer())
      .get('/storage/file?key=')
      .set('Authorization', 'Bearer owner-org-a');
    expect(readRes.status).toBe(400);

    const delRes = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer owner-org-a')
      .send({ key: '' });
    expect(delRes.status).toBe(400);
  });

  it('13. rejects path traversal and encoded dot-segment keys with 400', async () => {
    const res1 = await request(app.getHttpServer())
      .get('/storage/file?key=../../etc/passwd')
      .set('Authorization', 'Bearer owner-org-a');
    expect(res1.status).toBe(400);

    const res2 = await request(app.getHttpServer())
      .get(`/storage/file?key=orgs/${ORG_A}/%2e%2e/%2e%2e/.env`)
      .set('Authorization', 'Bearer owner-org-a');
    expect(res2.status).toBe(400);

    const res3 = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer owner-org-a')
      .send({ key: 'orgs\\..\\..\\secret.txt' });
    expect(res3.status).toBe(400);
  });

  // 14-15: Invalid MIME type & Oversized file upload
  it('14. rejects unsupported MIME types and spoofed executable payloads with 400', async () => {
    const exeRes = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer owner-org-a')
      .field('folder', 'organizations')
      .attach('file', Buffer.from('MZ\x90\x00fake'), {
        filename: 'logo.jpg',
        contentType: 'image/jpeg',
      });
    expect(exeRes.status).toBe(400);

    const txtRes = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer owner-org-a')
      .field('folder', 'organizations')
      .attach('file', Buffer.from('plain text'), {
        filename: 'notes.txt',
        contentType: 'text/plain',
      });
    expect(txtRes.status).toBe(400);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('15. rejects oversized file upload (over 5MB image limit & over 10MB Multer limit)', async () => {
    const sixMbBuffer = Buffer.concat([
      VALID_PNG_BUFFER,
      Buffer.alloc(5 * 1024 * 1024 + 1024, 0),
    ]);
    const res = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer owner-org-a')
      .field('folder', 'organizations')
      .attach('file', sixMbBuffer, {
        filename: 'huge.png',
        contentType: 'image/png',
      });
    expect(res.status).toBe(400);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  // 16: Storage provider failure handling (sanitized error without secrets/stack traces)
  it('16. sanitizes S3 provider errors without leaking credentials or bucket names', async () => {
    mockS3Send.mockRejectedValueOnce(
      new Error('AccessDenied on bucket qa-mock-bucket key=secret-internal-path'),
    );
    const delRes = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer owner-org-a')
      .send({ key: `orgs/${ORG_A}/organizations/2026/04/nonexistent.png` });

    expect(delRes.status).toBe(500);
    expect(JSON.stringify(delRes.body)).not.toContain('qa-mock-bucket');
    expect(JSON.stringify(delRes.body)).not.toContain('secret-internal-path');
  });

  // 17: Missing file retrieval & Missing multipart file upload
  it('17. returns 404 for missing key and 400 when upload omits file', async () => {
    const noSuchKeyErr: any = new Error('NoSuchKey');
    noSuchKeyErr.name = 'NoSuchKey';
    mockS3Send.mockRejectedValueOnce(noSuchKeyErr);

    const getRes = await request(app.getHttpServer())
      .get(`/storage/file?key=orgs/${ORG_A}/organizations/2026/04/missing.png`)
      .set('Authorization', 'Bearer owner-org-a');
    expect(getRes.status).toBe(404);

    const emptyUpload = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer owner-org-a')
      .field('folder', 'organizations');
    expect(emptyUpload.status).toBe(400);
  });

  // 18: Invalid / expired JWT & inactive / deleted user
  it('18. rejects invalid JWT, expired JWT, inactive user with 401 and no-org non-admin with 403', async () => {
    const invalidRes = await request(app.getHttpServer())
      .get(`/storage/file?key=orgs/${ORG_A}/organizations/2026/04/logo.png`)
      .set('Authorization', 'Bearer invalid-jwt');
    expect(invalidRes.status).toBe(401);

    const expiredRes = await request(app.getHttpServer())
      .post('/storage/upload')
      .set('Authorization', 'Bearer expired-jwt')
      .attach('file', VALID_PNG_BUFFER, {
        filename: 'logo.png',
        contentType: 'image/png',
      });
    expect(expiredRes.status).toBe(401);

    const inactiveRes = await request(app.getHttpServer())
      .delete('/storage')
      .set('Authorization', 'Bearer inactive-owner')
      .send({ key: `orgs/${ORG_A}/organizations/2026/04/logo.png` });
    expect(inactiveRes.status).toBe(401);

    const noOrgRes = await request(app.getHttpServer())
      .get(`/storage/file?key=orgs/${ORG_A}/organizations/2026/04/logo.png`)
      .set('Authorization', 'Bearer no-org-user');
    expect(noOrgRes.status).toBe(403);
  });
});
