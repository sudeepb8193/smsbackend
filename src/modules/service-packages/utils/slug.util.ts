import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Normalizes a string into a lowercase URL slug matching Module 11 conventions.
 */
export function slugifyPackageName(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'service-package';
}

/**
 * Generates an organization-unique package slug, appending -2, -3, ... when needed.
 */
export async function ensureUniquePackageSlug(
  prisma: PrismaClient | Prisma.TransactionClient,
  organizationId: string,
  desiredSlug: string,
  excludePackageId?: string,
): Promise<string> {
  const baseSlug = slugifyPackageName(desiredSlug).slice(0, 150);
  let candidate = baseSlug;
  let suffix = 2;

  while (true) {
    const existing = await prisma.sms_servicePackages.findFirst({
      where: {
        organizationId,
        slug: candidate,
        ...(excludePackageId ? { id: { not: excludePackageId } } : {}),
      },
      select: { id: true },
    });

    if (!existing) {
      return candidate;
    }

    const suffixStr = `-${suffix}`;
    candidate = `${baseSlug.slice(0, 160 - suffixStr.length)}${suffixStr}`;
    suffix++;
  }
}
