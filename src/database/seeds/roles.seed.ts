import {
  PrismaClient,
  sms_roles_roleType,
  sms_roles_status,
  sms_rolePermissions_scope,
} from '@prisma/client';

export interface PredefinedRoleConfig {
  name: string;
  slug: string;
  description: string;
  roleType: sms_roles_roleType;
  defaultScope: sms_rolePermissions_scope;
  permissionKeys: string[];
  permissionScopes?: Record<string, sms_rolePermissions_scope>;
}

export const PREDEFINED_SYSTEM_ROLES: PredefinedRoleConfig[] = [
  {
    name: 'Owner',
    slug: 'owner',
    description: 'Salon Organization Owner with full operational, administrative, and financial rights across all branches.',
    roleType: sms_roles_roleType.system,
    defaultScope: sms_rolePermissions_scope.all_branches,
    // Owner gets all registered permissions
    permissionKeys: ['*'],
  },
  {
    name: 'Branch Manager',
    slug: 'branch-manager',
    description: 'Manages daily branch appointments, stylist rosters, customers, inventory, and branch transactions.',
    roleType: sms_roles_roleType.system,
    defaultScope: sms_rolePermissions_scope.own_branch,
    permissionKeys: [
      'branches.view',
      'branches.edit',
      // Module 05: Employee / Staff Management (Assigned branch scope)
      'staff.view',
      'staff.create',
      'staff.update',
      'staff.edit',
      'staff_contact.view',
      'staff_contact.update',
      'staff_emergency.view',
      'staff_emergency.create',
      'staff_emergency.update',
      'staff_employment.view',
      'staff_qualification.view',
      'staff_qualification.create',
      'staff_qualification.update',
      'staff_document.view',
      'staff_document.upload',
      'staff_document.download',
      'staff_branch.view',
      'staff_branch.assign',
      'staff.export',
      // Module 06: Staff Designation & Service Assignment (Branch-Level Operations)
      'staff_designation.view',
      'staff_designation.create',
      'staff_designation.update',
      'staff_skill_rating.view',
      'staff_skill_rating.create',
      'staff_skill_rating.update',
      'staff_skill_rating.approve',
      'staff_skill_rating.reject',
      'staff_service.view',
      'staff_service.create',
      'staff_service.update',
      'staff_service_branch.view',
      'staff_service_branch.create',
      'staff_service_branch.update',
      'staff_service_branch.delete',
      // Module 07: Staff Scheduling (Branch Manager)
      'staff_schedule.view',
      'staff_schedule.create',
      'staff_schedule.update',
      'staff_schedule.delete',
      'staff_schedule.manage',
      'staff_schedule.approve',
      'staff_schedule.reject',
      'staff_schedule.export',
      'staff_schedule.print',
      // Module 08: Staff Attendance (Branch Manager)
      'staff_attendance.view',
      'staff_attendance.create',
      'staff_attendance.update',
      'staff_attendance.manage',
      'staff_attendance.approve',
      'staff_attendance.reject',
      'staff_attendance.export',
      'staff_attendance.print',
      'staff-attendance.view',
      'staff-attendance.create',
      'staff-attendance.edit',
      'staff-attendance.approve',
      'staff-attendance.export',
      'staff-attendance.print',
      // Module 09: Staff Leave Management (Branch Manager)
      'staff_leave.view',
      'staff_leave.create',
      'staff_leave.update',
      'staff_leave.manage',
      'staff_leave.approve',
      'staff_leave.reject',
      'staff_leave.export',
      'staff_leave.print',
      // Module 10: Service Category Management
      'service_categories.view',
      'service_categories.create',
      'service_categories.update',
      'service_categories.deactivate',
      'service_categories.delete',
      'service_categories.reorder',
      'service_categories.branch_settings',
      'service_categories.media',
      'appointments.view',
      'appointments.create',
      'appointments.edit',
      'appointments.delete',
      'appointments.approve',
      'appointments.update',
      'appointments.cancel',
      'appointments.reschedule',
      'appointments.check_in',
      'appointments.no_show',
      'appointments.manage',
      'appointments.waive_fee',
      // Module 11: Service Management
      'services.view',
      'services.create',
      'services.edit',
      'services.delete',
      'services.price',
      'services.media',
      'services.branch_availability',
      'services.commission',
      'services.required_products',
      'services.required_resources',
      // Module 12: Service Package Management (Branch Manager: view org catalog + own_branch ops)
      'service_packages.view',
      'service_packages.branch_availability',
      'service_packages.sell',
      'service_packages.purchase_history',
      'service_packages.redeem',
      'service_packages.reverse_redemption',
      'service_packages.redeem_eligibility',
      // Module 13: Add-on Management (Branch Manager: view org catalog + own_branch availability)
      'addons.view',
      'addons.branch_availability',
      // Module 14: Resource Management (Branch Manager: own_branch resources/blocks/maintenance + read-only resource types)
      'resource.view',
      'resource.create',
      'resource.edit',
      'resource.delete',
      'resource.manage',
      'resource.export',
      'resource.print',
      'inventory.view',
      'inventory.create',
      'inventory.edit',
      'customers.view',
      'customers.create',
      'customers.update',
      'customers.export',
      'customers.manage_status',
      'customers.merge',
      'customers.notes_managers_only',
      'customers.tags_manage',
      // Module 16: Customer CRM (Branch Manager)
      'customer_crm.timeline_view',
      'customer_crm.favorites_view',
      'customer_crm.favorites_manage',
      'customer_crm.segments_view',
      'customer_crm.metrics_view',
      // Module 17: Lead Management (Branch Manager)
      'leads.view',
      'leads.create',
      'leads.update',
      'leads.assign',
      'leads.bulk_assign',
      'leads.followup',
      'leads.convert',
      'leads.mark_lost',
      'leads.reopen',
      'billing.view',
      'billing.create',
      'billing.edit',
      'billing.approve',
      'billing.export',
      'billing.print',
      'reports.view',
      'reports.export',
      'reports.print',
    ],
  },
  {
    name: 'Front Desk',
    slug: 'front-desk',
    description: 'Handles client check-ins, appointments, cashier checkout, customer details, and appointment notifications.',
    roleType: sms_roles_roleType.system,
    defaultScope: sms_rolePermissions_scope.own_branch,
    permissionKeys: [
      'appointments.view',
      'appointments.create',
      'appointments.edit',
      'appointments.update',
      'appointments.cancel',
      'appointments.reschedule',
      'appointments.check_in',
      'appointments.no_show',
      'appointments.waive_fee',
      'customers.view',
      'customers.create',
      'customers.update',
      'customers.tags_manage',
      // Module 16: Customer CRM (Front Desk)
      'customer_crm.timeline_view',
      'customer_crm.favorites_view',
      'customer_crm.favorites_manage',
      'customer_crm.metrics_view',
      // Module 17: Lead Management (Front Desk)
      'leads.view',
      'leads.create',
      'leads.update',
      'leads.assign',
      'leads.followup',
      'leads.convert',
      'leads.mark_lost',
      'leads.reopen',
      'services.view',
      // Module 12: Service Package Management (Front Desk)
      'service_packages.view',
      'service_packages.sell',
      'service_packages.purchase_history',
      'service_packages.redeem',
      'service_packages.redeem_eligibility',
      // Module 13: Add-on Management (Front Desk: select add-ons during booking/checkout)
      'addons.view',
      'billing.view',
      'billing.create',
      'billing.print',
      // Module 05: Basic staff directory and skills view
      'staff.view',
      'staff_qualification.view',
      // Module 06: Service capability, verified skills & branch availability visibility for front desk booking
      'staff_designation.view',
      'staff_skill_rating.view',
      'staff_service.view',
      'staff_service_branch.view',
      // Module 07: Staff Scheduling (Front Desk view)
      'staff_schedule.view',
      'staff_schedule.print',
      // Module 08: Staff Attendance (Front Desk kiosk & operational view)
      'staff_attendance.view',
      'staff_attendance.create',
      'staff_attendance.print',
      'staff-attendance.view',
      'staff-attendance.create',
      'staff-attendance.print',
      // Module 09: Staff Leave Management (Front Desk view)
      'staff_leave.view',
      'staff_leave.print',
      // Module 14: Resource Management (Front Desk read-only visibility)
      'resource.view',
    ],
  },
  {
    name: 'Service Staff',
    slug: 'service-staff',
    description: 'Stylists, technicians, beauticians, and therapists providing client services and viewing schedules.',
    roleType: sms_roles_roleType.system,
    defaultScope: sms_rolePermissions_scope.own_branch,
    permissionKeys: [
      'appointments.view',
      'appointments.view_own',
      'appointments.update',
      'customers.view',
      // Module 16: Customer CRM (Service Staff: operational timeline + view favorites only)
      'customer_crm.timeline_view',
      'customer_crm.favorites_view',
      'services.view',
      // Module 12: Service Package Management (Service Staff eligibility check only)
      'service_packages.redeem_eligibility',
      // Module 13: Add-on Management (Service Staff: view/select eligible add-ons)
      'addons.view',
      // Module 05: Self-service employee profile, contacts, emergency, employment, skills, and documents
      'staff.view',
      'staff_contact.view',
      'staff_emergency.view',
      'staff_employment.view',
      'staff_qualification.view',
      'staff_document.view',
      // Module 06: Self-service personal profile views & skill declaration
      'staff_designation.view',
      'staff_skill_rating.view',
      'staff_skill_rating.create',
      'staff_service.view',
      'staff_service_branch.view',
      'staff_commission.view',
      // Module 07: Staff Scheduling (Self-service schedule view, availability preferences, personal block request)
      'staff_schedule.view',
      'staff_schedule.create',
      'staff_schedule.update',
      // Module 08: Staff Attendance (Self-service punch & correction)
      'staff_attendance.view',
      'staff_attendance.create',
      'staff_attendance.update',
      'staff-attendance.view',
      'staff-attendance.create',
      'staff-attendance.edit',
      // Module 09: Staff Leave Management (Service Staff self-service)
      'staff_leave.view',
      'staff_leave.create',
      'staff_leave.update',
      // Branch context (view own assigned branch)
      'branch.view',
      'branches.view',
      // Module 14: Resource Management (Service Staff read-only visibility)
      'resource.view',
    ],
  },
  {
    name: 'Inventory Manager',
    slug: 'inventory-manager',
    description: 'Monitors inventory levels, product replenishment, purchase orders, and salon supply usage.',
    roleType: sms_roles_roleType.system,
    defaultScope: sms_rolePermissions_scope.own_branch,
    permissionKeys: [
      'inventory.view',
      'inventory.create',
      'inventory.edit',
      'inventory.delete',
      'services.view',
      'reports.view',
      'reports.export',
    ],
  },
  {
    name: 'Accountant',
    slug: 'accountant',
    description: 'Reviews sales revenue, invoices, tax summaries, audit trails, and financial performance reports.',
    roleType: sms_roles_roleType.system,
    defaultScope: sms_rolePermissions_scope.all_branches,
    permissionKeys: [
      'organizations.view',
      'branches.view',
      'customers.view',
      // Module 16: Customer CRM (Accountant: financial timeline events & metrics read-only)
      'customer_crm.timeline_view',
      'customer_crm.metrics_view',
      // Module 05: Basic staff directory and employment history view
      'staff.view',
      'staff_employment.view',
      // Module 06: Commission configuration visibility & reports
      'staff_commission.view',
      'staff_commission.export',
      'staff_commission.print',
      // Module 08: Staff Attendance (Approved records & payroll-ready reports)
      'staff_attendance.view',
      'staff_attendance.export',
      'staff_attendance.print',
      'staff-attendance.view',
      'staff-attendance.export',
      'staff-attendance.print',
      // Module 09: Staff Leave Management (Accountant payroll-ready view)
      'staff_leave.view',
      'staff_leave.export',
      'staff_leave.print',
      'billing.view',
      'billing.export',
      'billing.print',
      'reports.view',
      'reports.export',
      'reports.print',
      'audit.view',
      // Module 12: Service Package Management (Accountant read-only visibility)
      'service_packages.view',
      'service_packages.purchase_history',
    ],
  },
  {
    name: 'Marketing Manager',
    slug: 'marketing-manager',
    description: 'Plans client acquisition campaigns, loyalty packages, customer communications, and analytics.',
    roleType: sms_roles_roleType.system,
    defaultScope: sms_rolePermissions_scope.all_branches,
    permissionKeys: [
      'customers.view',
      'customers.export',
      'customers.tags_manage',
      // Module 16: Customer CRM (Marketing Manager: segmentation + metrics, NO segment deletion, NO confidential notes)
      'customer_crm.timeline_view',
      'customer_crm.segments_view',
      'customer_crm.segments_create',
      'customer_crm.segments_update',
      'customer_crm.segments_recalculate',
      'customer_crm.segments_members_manage',
      'customer_crm.metrics_view',
      // Module 17: Lead Management (Marketing Manager: capture, source tracking, follow-ups, bulk assignment, lost/reopen; no direct customer conversion)
      'leads.view',
      'leads.create',
      'leads.update',
      'leads.assign',
      'leads.bulk_assign',
      'leads.followup',
      'leads.mark_lost',
      'leads.reopen',
      'services.view',
      // Module 06: Staff specialty/designation and verified skills visibility for promotions
      'staff_designation.view',
      'staff_skill_rating.view',
      // Module 10: Service Category Management (View Access)
      'service_categories.view',
      // Module 12: Service Package Management (Marketing Manager view-only)
      'service_packages.view',
      // Module 13: Add-on Management (Marketing Manager view-only for upsell planning)
      'addons.view',
      'reports.view',
      'reports.export',
    ],
  },
  {
    name: 'Customer',
    slug: 'customer',
    description: 'Self-service customer portal account for booking appointments, viewing service menus, and receipts.',
    roleType: sms_roles_roleType.system,
    defaultScope: sms_rolePermissions_scope.own_branch,
    permissionKeys: [
      'appointments.view',
      'appointments.view_own',
      'appointments.create',
      'appointments.reschedule',
      'appointments.cancel',
      'services.view',
      // Module 12: Customer portal self-service view ONLY
      'service_packages.customer_view',
      // Module 15: Customer portal own profile view & update ONLY
      'customers.customer_view',
      'customers.customer_update',
      // Module 16: Customer portal own CRM timeline & favorites ONLY
      'customer_crm.customer_view',
      'customer_crm.customer_update',
    ],
    permissionScopes: {
      'appointments.view': sms_rolePermissions_scope.all_branches,
      'appointments.view_own': sms_rolePermissions_scope.all_branches,
      'appointments.create': sms_rolePermissions_scope.all_branches,
      'appointments.reschedule': sms_rolePermissions_scope.all_branches,
      'appointments.cancel': sms_rolePermissions_scope.all_branches,
      'service_packages.customer_view': sms_rolePermissions_scope.all_branches,
      'customers.customer_view': sms_rolePermissions_scope.all_branches,
      'customers.customer_update': sms_rolePermissions_scope.all_branches,
      'customer_crm.customer_view': sms_rolePermissions_scope.all_branches,
      'customer_crm.customer_update': sms_rolePermissions_scope.all_branches,
    },
  },
];

/**
 * Initializes predefined system roles idempotently for a given organization.
 * If organizationId is not provided, seeds global system roles where organizationId is null.
 */
export async function seedOrganizationSystemRoles(
  prisma: PrismaClient,
  organizationId: string | null = null,
): Promise<{ rolesCreated: number; permissionsAssigned: number }> {
  // Fetch ALL permissions (including legacy) so we can identify and strip legacy Module 15 keys safely
  const allDbPermissions = await prisma.sms_permissions.findMany({
    select: {
      id: true,
      moduleCode: true,
      permissionKey: true,
      isLegacy: true,
    },
  });
  const allPermissions = allDbPermissions.filter((p) => !p.isLegacy);
  const permKeyById = new Map<string, string>(
    allDbPermissions.map((p) => [p.id, p.permissionKey]),
  );
  const permissionMap = new Map(allPermissions.map((p) => [p.permissionKey, p.id]));

  let rolesCreated = 0;
  let permissionsAssigned = 0;

  for (const roleDef of PREDEFINED_SYSTEM_ROLES) {
    // Check if role already exists for this org (or global null)
    let role = await prisma.sms_roles.findFirst({
      where: {
        organizationId,
        slug: roleDef.slug,
        deletedAt: null,
      },
    });

    if (!role) {
      role = await prisma.sms_roles.create({
        data: {
          organizationId,
          name: roleDef.name,
          slug: roleDef.slug,
          description: roleDef.description,
          roleType: sms_roles_roleType.system,
          status: sms_roles_status.active,
        },
      });
      rolesCreated++;
    }

    // Determine target permission IDs
    const targetPermissionIds: string[] = [];
    if (roleDef.permissionKeys.includes('*')) {
      targetPermissionIds.push(
        ...allPermissions
          .filter(
            (p) =>
              p.permissionKey !== 'customers.customer_view' &&
              p.permissionKey !== 'customers.customer_update' &&
              p.permissionKey !== 'customer_crm.customer_view' &&
              p.permissionKey !== 'customer_crm.customer_update',
          )
          .map((p) => p.id),
      );
    } else {
      for (const key of roleDef.permissionKeys) {
        const permId = permissionMap.get(key);
        if (permId) {
          targetPermissionIds.push(permId);
        }
      }
    }

    // Reconcile Module 12 (service_packages / service-package), Module 13 (addons / addon), Module 14 (resource / resources), & Module 15 (customer / customers) role permissions cleanly
    const managedModulePermIds = allDbPermissions
      .filter(
        (p) =>
          p.moduleCode === 'service_packages' ||
          p.moduleCode === 'service-package' ||
          p.moduleCode === 'addons' ||
          p.moduleCode === 'addon' ||
          p.moduleCode === 'resource' ||
          p.moduleCode === 'resources' ||
          p.moduleCode === 'customer' ||
          p.moduleCode === 'customers' ||
          p.moduleCode === 'customer-crm' ||
          p.moduleCode === 'customer_crm' ||
          p.moduleCode === 'leads' ||
          p.moduleCode === 'lead' ||
          p.moduleCode === 'appointments' ||
          p.moduleCode === 'appointment',
      )
      .map((p) => p.id);

    if (managedModulePermIds.length > 0) {
      await prisma.sms_rolePermissions.deleteMany({
        where: {
          roleId: role.id,
          permissionId: {
            in: managedModulePermIds.filter((id) => !targetPermissionIds.includes(id)),
          },
        },
      });
    }

    // Assign role permissions idempotently
    for (const permissionId of targetPermissionIds) {
      const permKey = permKeyById.get(permissionId);
      const expectedScope =
        (permKey && roleDef.permissionScopes?.[permKey]) || roleDef.defaultScope;
      const existing = await prisma.sms_rolePermissions.findUnique({
        where: {
          roleId_permissionId: {
            roleId: role.id,
            permissionId,
          },
        },
      });

      if (!existing) {
        await prisma.sms_rolePermissions.create({
          data: {
            roleId: role.id,
            permissionId,
            scope: expectedScope,
          },
        });
        permissionsAssigned++;
      } else if (
        managedModulePermIds.includes(permissionId) &&
        existing.scope !== expectedScope
      ) {
        await prisma.sms_rolePermissions.update({
          where: { id: existing.id },
          data: { scope: expectedScope },
        });
      }
    }
  }

  // Ensure platform Super Admin role does not retain tenant Module 12 or Module 13 permissions
  const superAdminRole = await prisma.sms_roles.findFirst({
    where: {
      organizationId,
      slug: 'super-admin',
      deletedAt: null,
    },
    select: { id: true },
  });
  if (superAdminRole) {
    const excludedTenantPermIds = allPermissions
      .filter(
        (p) =>
          p.moduleCode === 'service_packages' ||
          p.moduleCode === 'service-package' ||
          p.moduleCode === 'addons' ||
          p.moduleCode === 'addon',
      )
      .map((p) => p.id);
    if (excludedTenantPermIds.length > 0) {
      await prisma.sms_rolePermissions.deleteMany({
        where: {
          roleId: superAdminRole.id,
          permissionId: { in: excludedTenantPermIds },
        },
      });
    }
  }

  return { rolesCreated, permissionsAssigned };
}

/**
 * Seeds roles across all existing organizations
 */
export async function seedAllOrganizationsRoles(prisma: PrismaClient) {
  // 1. Seed global system roles (where organizationId is null)
  const globalRes = await seedOrganizationSystemRoles(prisma, null);
  console.log(`Global system roles: created ${globalRes.rolesCreated} roles, assigned ${globalRes.permissionsAssigned} permissions.`);

  const orgs = await prisma.sms_organizations.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true },
  });

  console.log(`Found ${orgs.length} organizations to initialize system roles.`);
  for (const org of orgs) {
    const res = await seedOrganizationSystemRoles(prisma, org.id);
    console.log(`Organization [${org.name}]: created ${res.rolesCreated} roles, assigned ${res.permissionsAssigned} permissions.`);
  }
}
