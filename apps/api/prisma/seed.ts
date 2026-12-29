/**
 * Rentok development seed (idempotent).
 *
 *   pnpm db:seed
 *
 * 1. Creates/refreshes the demo accounts in GoTrue (Supabase Auth) via the admin API.
 * 2. Upserts matching rows in `users` / `profiles` (deterministic UUIDs so re-runs never duplicate).
 * 3. Upserts a small set of demo listings + rentable units so the app has content to browse.
 *
 * Passwords are dev-only values from `.env` (SEED_* variables). Never run against production.
 */
import { loadEnvFiles } from '../src/common/config/load-env';
import { parseEnv } from '../src/common/config/env.schema';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient, type Prisma, type UserRole } from '@prisma/client';
import { z } from 'zod';
import { INDIAN_CITIES, type IndianCity } from './data/indian-cities';

loadEnvFiles();

const env = parseEnv(process.env);

function seedEnv(key: string, fallback: string): string {
  const value = process.env[key];
  return value && value.trim() !== '' ? value : fallback;
}

const SEED_USERS: {
  id: string;
  email: string;
  password: string;
  role: UserRole;
  fullName: string;
  bio: string;
}[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    email: seedEnv('SEED_ADMIN_EMAIL', 'admin@rentok.local'),
    password: seedEnv('SEED_ADMIN_PASSWORD', 'RentokDemo!Admin1'),
    role: 'admin',
    fullName: 'Rentok Admin',
    bio: 'Marketplace operations and trust & safety.',
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    email: seedEnv('SEED_LANDLORD_EMAIL', 'landlord@rentok.local'),
    password: seedEnv('SEED_LANDLORD_PASSWORD', 'RentokDemo!Landlord1'),
    role: 'landlord',
    fullName: 'Ravi Landlord',
    bio: 'Owns and manages long-term rentals in Bengaluru.',
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    email: seedEnv('SEED_TENANT_EMAIL', 'tenant@rentok.local'),
    password: seedEnv('SEED_TENANT_PASSWORD', 'RentokDemo!Tenant1'),
    role: 'tenant',
    fullName: 'Asha Tenant',
    bio: 'Looking for a long-term 2BHK in Bengaluru.',
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    email: seedEnv('SEED_BOTH_EMAIL', 'both@rentok.local'),
    password: seedEnv('SEED_BOTH_PASSWORD', 'RentokDemo!Both1'),
    role: 'both',
    fullName: 'Meera Both',
    bio: 'Rents out a spare room and rents her own place.',
  },
];

const authUserSchema = z.object({ id: z.string().uuid(), email: z.string().optional() });
type AuthUser = z.infer<typeof authUserSchema>;
const authUserListSchema = z.object({ users: z.array(authUserSchema) });

async function gotrueRequest(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });
}

async function findAuthUserByEmail(baseUrl: string, token: string, email: string): Promise<AuthUser | undefined> {
  const wanted = email.toLowerCase();
  for (let page = 1; page <= 50; page += 1) {
    const res = await gotrueRequest(`${baseUrl}/admin/users?page=${page}&per_page=100`, token);
    if (!res.ok) {
      throw new Error(`GoTrue admin list failed (${res.status}): ${await res.text()}`);
    }
    const parsed = authUserListSchema.parse(await res.json());
    const match = parsed.users.find((user) => user.email?.toLowerCase() === wanted);
    if (match) {
      return match;
    }
    if (parsed.users.length < 100) {
      return undefined;
    }
  }
  return undefined;
}

async function ensureAuthUser(
  baseUrl: string,
  token: string,
  input: { email: string; password: string; fullName: string },
): Promise<AuthUser> {
  const res = await gotrueRequest(`${baseUrl}/admin/users`, token, {
    method: 'POST',
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { full_name: input.fullName },
    }),
  });
  if (res.ok) {
    return authUserSchema.parse(await res.json());
  }
  if (res.status === 422) {
    const existing = await findAuthUserByEmail(baseUrl, token, input.email);
    if (existing) {
      return existing;
    }
  }
  throw new Error(`GoTrue admin create failed for ${input.email} (${res.status}): ${await res.text()}`);
}

function monthsFromNow(months: number): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, 1));
}

interface CityListingTemplate {
  title: string;
  description: string;
  propertyType: Prisma.ListingUncheckedCreateInput['propertyType'];
  listingCategory: Prisma.ListingUncheckedCreateInput['listingCategory'];
  furnishingStatus: Prisma.ListingUncheckedCreateInput['furnishingStatus'];
  unitType: Prisma.RentableUnitUncheckedCreateInput['unitType'];
  bedrooms: number;
  bathrooms: number;
  rentPaise: bigint;
  areaSqft: number;
  occupancyLimit: number;
  utilitiesIncluded: boolean;
  amenities: string[];
  tenantTypes: string[];
}

const CITY_LISTING_TEMPLATES: readonly CityListingTemplate[] = [
  {
    title: 'Semi-furnished 2BHK flat close to the metro',
    description:
      'Bright 2BHK on a quiet residential lane with covered parking, lift and 24x7 water supply. ' +
      'Walkable to the metro station, supermarkets and daily-needs stores. Long-term tenants preferred.',
    propertyType: 'flat',
    listingCategory: 'private_unit',
    furnishingStatus: 'semi_furnished',
    unitType: 'entire_place',
    bedrooms: 2,
    bathrooms: 2,
    rentPaise: 2_800_000n,
    areaSqft: 980,
    occupancyLimit: 4,
    utilitiesIncluded: false,
    amenities: ['covered_parking', 'lift', 'power_backup', 'gated_society'],
    tenantTypes: ['working_professional', 'family'],
  },
  {
    title: 'Furnished single room in a professional PG',
    description:
      'Single-occupancy furnished room with attached bathroom, Wi-Fi, meals and weekly housekeeping. ' +
      'Ideal for working professionals new to the city. Minimum three-month stay.',
    propertyType: 'pg',
    listingCategory: 'shared_space',
    furnishingStatus: 'furnished',
    unitType: 'room',
    bedrooms: 3,
    bathrooms: 3,
    rentPaise: 1_100_000n,
    areaSqft: 350,
    occupancyLimit: 1,
    utilitiesIncluded: true,
    amenities: ['wifi', 'meals', 'laundry', 'housekeeping'],
    tenantTypes: ['working_professional', 'student'],
  },
  {
    title: 'Independent room with attached bath in a family home',
    description:
      'Quiet independent room on the ground floor with a private entrance and attached bathroom. ' +
      'Suitable for a working professional or student looking for a calm, long-term stay.',
    propertyType: 'independent_room',
    listingCategory: 'private_unit',
    furnishingStatus: 'unfurnished',
    unitType: 'room',
    bedrooms: 1,
    bathrooms: 1,
    rentPaise: 850_000n,
    areaSqft: 280,
    occupancyLimit: 2,
    utilitiesIncluded: false,
    amenities: ['two_wheeler_parking', 'water_supply_24x7'],
    tenantTypes: ['working_professional', 'student'],
  },
  {
    title: 'Room in a friendly shared flat near IT offices',
    description:
      'Furnished bedroom in a 3BHK shared by two working professionals. Fully equipped kitchen, ' +
      'washing machine and balcony access. Short commute to nearby IT parks.',
    propertyType: 'shared_flat',
    listingCategory: 'shared_space',
    furnishingStatus: 'furnished',
    unitType: 'room',
    bedrooms: 1,
    bathrooms: 1,
    rentPaise: 1_450_000n,
    areaSqft: 400,
    occupancyLimit: 1,
    utilitiesIncluded: false,
    amenities: ['wifi', 'washing_machine', 'fridge', 'balcony'],
    tenantTypes: ['working_professional', 'student'],
  },
  {
    title: 'Spacious 3BHK independent house for families',
    description:
      'Well-maintained 3BHK independent house with a small garden, two-wheeler and car parking. ' +
      'Close to schools, hospitals and public transport. Suitable for long-term family tenants.',
    propertyType: 'entire_property',
    listingCategory: 'entire_property',
    furnishingStatus: 'semi_furnished',
    unitType: 'entire_place',
    bedrooms: 3,
    bathrooms: 3,
    rentPaise: 3_600_000n,
    areaSqft: 1650,
    occupancyLimit: 6,
    utilitiesIncluded: false,
    amenities: ['covered_parking', 'security_guard', 'gated_society', 'power_backup'],
    tenantTypes: ['family'],
  },
];

function buildCityListings(
  users: { landlordId: string; bothId: string },
  availableFrom: Date,
): {
  listing: Prisma.ListingUncheckedCreateInput;
  units: Prisma.RentableUnitUncheckedCreateInput[];
}[] {
  return INDIAN_CITIES.filter((city) => city.name !== 'Bengaluru').map((city, index) => {
    const template = CITY_LISTING_TEMPLATES[index % CITY_LISTING_TEMPLATES.length] ?? CITY_LISTING_TEMPLATES[0];
    if (!template) {
      throw new Error('City listing templates are missing.');
    }
    return buildCityListing(users, availableFrom, city, template, index);
  });
}

function buildCityListing(
  users: { landlordId: string; bothId: string },
  availableFrom: Date,
  city: IndianCity,
  template: CityListingTemplate,
  index: number,
): {
  listing: Prisma.ListingUncheckedCreateInput;
  units: Prisma.RentableUnitUncheckedCreateInput[];
} {
  const suffix = String(index + 1).padStart(2, '0');
  const listingId = `00000000-0000-4000-8000-0000000011${suffix}`;
  const unitId = `00000000-0000-4000-8000-0000000021${suffix}`;
  const title = `${template.title}, ${city.locality}`;
  return {
    listing: {
      id: listingId,
      landlordId: index % 2 === 0 ? users.landlordId : users.bothId,
      title,
      description: `${template.description} Located in ${city.locality}, ${city.name}.`,
      propertyType: template.propertyType,
      listingCategory: template.listingCategory,
      addressLine: `${10 + index}, ${city.locality} Main Road`,
      locality: city.locality,
      landmark: city.landmark,
      city: city.name,
      district: city.district,
      state: city.state,
      postalCode: city.postalCode,
      latitude: city.latitude,
      longitude: city.longitude,
      monthlyRentPaise: template.rentPaise,
      securityDepositPaise: template.rentPaise * 2n,
      maintenanceChargePaise: 150_000n,
      maintenanceFrequency: 'monthly',
      bedrooms: template.bedrooms,
      bathrooms: template.bathrooms,
      furnishingStatus: template.furnishingStatus,
      floorNumber: 1 + (index % 4),
      totalFloors: 4,
      areaSqft: template.areaSqft,
      amenities: template.amenities,
      houseRules: 'No smoking indoors. Quiet hours after 10 PM.',
      tenantPreferences: { preferred_tenant_types: template.tenantTypes },
      availableFrom,
      minimumStayMonths: 6,
      occupancyLimit: template.occupancyLimit,
      utilitiesIncluded: template.utilitiesIncluded,
      utilitiesNotes: template.utilitiesIncluded ? 'Rent includes utilities and Wi-Fi.' : 'Billed at actuals.',
      status: 'active',
      publishedAt: new Date(),
    },
    units: [
      {
        id: unitId,
        listingId,
        label: 'Default',
        unitType: template.unitType,
        occupancyLimit: template.occupancyLimit,
      },
    ],
  };
}

function buildListings(users: { landlordId: string; bothId: string }): {
  listing: Prisma.ListingUncheckedCreateInput;
  units: Prisma.RentableUnitUncheckedCreateInput[];
}[] {
  const availableFrom = monthsFromNow(1);

  const flatId = '00000000-0000-4000-8000-000000001001';
  const pgId = '00000000-0000-4000-8000-000000001002';
  const roomId = '00000000-0000-4000-8000-000000001003';

  return [
    ...buildCityListings(users, availableFrom),
    {
      listing: {
        id: flatId,
        landlordId: users.landlordId,
        title: 'Spacious 2BHK flat near Indiranagar Metro',
        description:
          'Semi-furnished 2BHK on the second floor with covered two-wheeler parking, 24x7 water supply, ' +
          'and a 5-minute walk to Indiranagar Metro station. Long-term tenants preferred.',
        propertyType: 'flat',
        listingCategory: 'private_unit',
        addressLine: '12, 100 Feet Road',
        locality: 'Indiranagar',
        landmark: 'Near Indiranagar Metro Station',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        postalCode: '560038',
        latitude: 12.9716,
        longitude: 77.6412,
        monthlyRentPaise: 3_500_000n,
        securityDepositPaise: 7_000_000n,
        maintenanceChargePaise: 250_000n,
        maintenanceFrequency: 'monthly',
        bedrooms: 2,
        bathrooms: 2,
        furnishingStatus: 'semi_furnished',
        floorNumber: 2,
        totalFloors: 4,
        areaSqft: 1050,
        amenities: ['covered_parking', 'lift', 'power_backup', 'gated_society', 'water_supply_24x7'],
        houseRules: 'No smoking indoors. Quiet hours after 10 PM.',
        tenantPreferences: { preferred_tenant_types: ['working_professional', 'family'], notes: 'Long-term only.' },
        availableFrom,
        minimumStayMonths: 11,
        occupancyLimit: 4,
        utilitiesIncluded: false,
        utilitiesNotes: 'Electricity and water billed at actuals.',
        status: 'active',
        publishedAt: new Date(),
      },
      units: [
        {
          id: '00000000-0000-4000-8000-000000002001',
          listingId: flatId,
          label: 'Default',
          unitType: 'entire_place',
          occupancyLimit: 4,
        },
      ],
    },
    {
      listing: {
        id: pgId,
        landlordId: users.landlordId,
        title: 'Premium PG for working professionals in Koramangala',
        description:
          'Three single-occupancy rooms with attached bathrooms, home-style vegetarian meals, Wi-Fi, ' +
          'laundry and daily housekeeping. Ideal for working professionals relocating to Bengaluru.',
        propertyType: 'pg',
        listingCategory: 'shared_space',
        addressLine: '48, 5th Block',
        locality: 'Koramangala',
        landmark: 'Near Forum Mall',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        postalCode: '560095',
        latitude: 12.9352,
        longitude: 77.6245,
        monthlyRentPaise: 1_200_000n,
        securityDepositPaise: 1_200_000n,
        maintenanceChargePaise: 150_000n,
        maintenanceFrequency: 'monthly',
        bedrooms: 3,
        bathrooms: 3,
        furnishingStatus: 'furnished',
        floorNumber: 1,
        totalFloors: 3,
        areaSqft: 1200,
        amenities: ['wifi', 'meals', 'laundry', 'housekeeping', 'power_backup', 'cctv'],
        houseRules: 'Guests not allowed after 9 PM. No alcohol.',
        tenantPreferences: { preferred_tenant_types: ['working_professional', 'student'] },
        availableFrom,
        minimumStayMonths: 3,
        occupancyLimit: 3,
        utilitiesIncluded: true,
        utilitiesNotes: 'Rent includes electricity, water, Wi-Fi and meals.',
        status: 'active',
        publishedAt: new Date(),
      },
      units: [
        {
          id: '00000000-0000-4000-8000-000000002002',
          listingId: pgId,
          label: 'Room A (single occupancy)',
          unitType: 'room',
          monthlyRentOverridePaise: 1_200_000n,
          occupancyLimit: 1,
        },
        {
          id: '00000000-0000-4000-8000-000000002003',
          listingId: pgId,
          label: 'Room B (single occupancy)',
          unitType: 'room',
          monthlyRentOverridePaise: 1_250_000n,
          occupancyLimit: 1,
        },
        {
          id: '00000000-0000-4000-8000-000000002004',
          listingId: pgId,
          label: 'Room C (single occupancy)',
          unitType: 'room',
          monthlyRentOverridePaise: 1_150_000n,
          occupancyLimit: 1,
        },
      ],
    },
    {
      listing: {
        id: roomId,
        landlordId: users.bothId,
        title: 'Independent room in a friendly 3BHK shared flat, HSR Layout',
        description:
          'Furnished bedroom with attached bathroom in a calm 3BHK shared by two working professionals. ' +
          'Balcony access, fully equipped kitchen, and a short walk to HSR BDA Complex.',
        propertyType: 'shared_flat',
        listingCategory: 'shared_space',
        addressLine: '17, Sector 2',
        locality: 'HSR Layout',
        landmark: 'Near BDA Complex',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        postalCode: '560102',
        latitude: 12.9121,
        longitude: 77.6446,
        monthlyRentPaise: 1_600_000n,
        securityDepositPaise: 3_200_000n,
        maintenanceChargePaise: 100_000n,
        maintenanceFrequency: 'monthly',
        bedrooms: 3,
        bathrooms: 3,
        furnishingStatus: 'furnished',
        floorNumber: 3,
        totalFloors: 5,
        areaSqft: 1400,
        amenities: ['wifi', 'washing_machine', 'fridge', 'lift', 'power_backup', 'balcony'],
        houseRules: 'Shared flat — keep common areas clean. No overnight guests without notice.',
        tenantPreferences: { preferred_tenant_types: ['working_professional', 'student'] },
        availableFrom,
        minimumStayMonths: 6,
        occupancyLimit: 1,
        utilitiesIncluded: false,
        utilitiesNotes: 'Split equally among flatmates.',
        status: 'active',
        publishedAt: new Date(),
      },
      units: [
        {
          id: '00000000-0000-4000-8000-000000002005',
          listingId: roomId,
          label: 'Default',
          unitType: 'room',
          occupancyLimit: 1,
        },
      ],
    },
  ];
}

async function main(): Promise<void> {
  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to run the development seed with NODE_ENV=production.');
  }

  const baseUrl = env.SUPABASE_AUTH_URL.replace(/\/+$/, '');
  const jwt = new JwtService({ secret: env.SUPABASE_JWT_SECRET });
  const adminToken = jwt.sign(
    { aud: env.SUPABASE_JWT_AUDIENCE, iss: 'supabase', role: 'service_role', sub: 'rentok-seed' },
    { expiresIn: '5m' },
  );

  const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
  try {
    const seededUsers: Record<string, string> = {};

    for (const seedUser of SEED_USERS) {
      const authUser = await ensureAuthUser(baseUrl, adminToken, {
        email: seedUser.email,
        password: seedUser.password,
        fullName: seedUser.fullName,
      });
      const profileFields = { fullName: seedUser.fullName, bio: seedUser.bio };
      await prisma.user.upsert({
        where: { id: seedUser.id },
        create: {
          id: seedUser.id,
          authUserId: authUser.id,
          email: seedUser.email,
          role: seedUser.role,
          profile: { create: profileFields },
        },
        update: {
          authUserId: authUser.id,
          email: seedUser.email,
          role: seedUser.role,
          accountStatus: 'active',
          profile: {
            upsert: {
              create: profileFields,
              update: profileFields,
            },
          },
        },
      });
      seededUsers[seedUser.role === 'both' ? 'both' : seedUser.role] = seedUser.id;
      console.log(`  seeded user  ${seedUser.role.padEnd(8)} ${seedUser.email}`);
    }

    const landlordId = seededUsers.landlord;
    const bothId = seededUsers.both;
    if (!landlordId || !bothId) {
      throw new Error('Seed landlord/both accounts are missing.');
    }

    for (const { listing, units } of buildListings({ landlordId, bothId })) {
      const { id, ...fields } = listing;
      if (!id) {
        throw new Error('Seed listing is missing a deterministic id.');
      }
      await prisma.listing.upsert({
        where: { id },
        create: listing,
        update: fields,
      });
      for (const unit of units) {
        const { id: unitId, ...unitFields } = unit;
        if (!unitId) {
          throw new Error('Seed unit is missing a deterministic id.');
        }
        await prisma.rentableUnit.upsert({
          where: { id: unitId },
          create: unit,
          update: unitFields,
        });
      }
      console.log(`  seeded listing "${listing.title}" (${units.length} unit${units.length === 1 ? '' : 's'})`);
    }

    console.log('Seed complete.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('Seed failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
