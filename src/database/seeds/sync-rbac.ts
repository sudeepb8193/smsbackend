import { PrismaClient } from '@prisma/client';
import { seedPermissions } from './permissions.seed';
import { seedAllOrganizationsRoles } from './roles.seed';

async function main() {
  const prisma = new PrismaClient();
  try {
    const count = await seedPermissions(prisma);
    console.log(`Synced ${count} permission definitions.`);
    await seedAllOrganizationsRoles(prisma);
    console.log('Synchronized predefined system roles across organizations.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('RBAC sync failed:', err);
  process.exit(1);
});
