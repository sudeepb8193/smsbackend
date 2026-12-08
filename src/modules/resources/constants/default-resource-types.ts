import { sms_activeInactive, sms_resourceTypes_category } from '@prisma/client';

export interface DefaultResourceTypeSeed {
  name: string;
  category: sms_resourceTypes_category;
  description: string;
  iconKey: string;
  status: sms_activeInactive;
}

export const DEFAULT_RESOURCE_TYPES: DefaultResourceTypeSeed[] = [
  {
    name: 'Styling Chair',
    category: sms_resourceTypes_category.chair,
    description: 'Standard salon styling chair and mirror station',
    iconKey: 'armchair',
    status: sms_activeInactive.active,
  },
  {
    name: 'Treatment Room',
    category: sms_resourceTypes_category.room,
    description: 'Private enclosed room for facials, waxing, and specialized treatments',
    iconKey: 'door-open',
    status: sms_activeInactive.active,
  },
  {
    name: 'Spa Bed',
    category: sms_resourceTypes_category.bed,
    description: 'Dedicated spa and massage therapy bed',
    iconKey: 'bed',
    status: sms_activeInactive.active,
  },
  {
    name: 'Makeup Station',
    category: sms_resourceTypes_category.makeup_station,
    description: 'Illuminated makeup artistry station and vanity',
    iconKey: 'palette',
    status: sms_activeInactive.active,
  },
];

/**
 * Idempotently seeds the 4 standard resource types for an organization.
 * Can be called inside a Prisma interactive transaction (`tx`) or with `PrismaClient`.
 */
export async function seedDefaultResourceTypesForOrg(
  prismaOrTx: any,
  organizationId: string,
): Promise<number> {
  let createdCount = 0;

  for (const rt of DEFAULT_RESOURCE_TYPES) {
    const existing = await prismaOrTx.sms_resourceTypes.findFirst({
      where: {
        organizationId,
        name: { equals: rt.name, mode: 'insensitive' },
      },
      select: { id: true },
    });

    if (!existing) {
      await prismaOrTx.sms_resourceTypes.create({
        data: {
          organizationId,
          name: rt.name,
          category: rt.category,
          description: rt.description,
          iconKey: rt.iconKey,
          status: rt.status,
        },
      });
      createdCount++;
    }
  }

  return createdCount;
}
