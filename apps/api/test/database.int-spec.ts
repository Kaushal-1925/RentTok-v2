import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../src/common/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';

const APPLICATION_TABLES = [
  'users',
  'profiles',
  'listings',
  'listing_photos',
  'rentable_units',
  'property_visits',
  'rental_applications',
  'tenancies',
  'rent_records',
  'conversations',
  'messages',
  'favorites',
  'reviews',
  'notifications',
  'notification_preferences',
  'device_tokens',
  'reports',
  'audit_logs',
] as const;

const PUBLIC_VIEWS = ['public_profiles', 'public_listings', 'public_listing_photos', 'public_rentable_units'];

describe('Database schema, constraints and triggers (integration)', () => {
  let prisma: PrismaService;

  beforeAll(() => {
    prisma = new PrismaService(new AppConfigService());
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('has all required extensions installed', async () => {
    const rows = await prisma.$queryRaw<{ extname: string }[]>`SELECT extname FROM pg_extension`;
    const installed = rows.map((row) => row.extname);
    for (const extension of ['postgis', 'pgcrypto', 'citext', 'pg_trgm', 'btree_gist']) {
      expect(installed).toContain(extension);
    }
  });

  it('creates every application table, all with RLS enabled', async () => {
    const rows = await prisma.$queryRaw<{ relname: string; relrowsecurity: boolean }[]>`
      SELECT c.relname, c.relrowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
    `;
    const byName = new Map(rows.map((row) => [row.relname, row.relrowsecurity]));
    for (const table of APPLICATION_TABLES) {
      expect(byName.has(table)).toBe(true);
      expect(byName.get(table)).toBe(true);
    }
  });

  it('creates the curated public views and the RLS helper function', async () => {
    const views = await prisma.$queryRaw<{ relname: string }[]>`
      SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'v'
    `;
    const viewNames = views.map((row) => row.relname);
    for (const view of PUBLIC_VIEWS) {
      expect(viewNames).toContain(view);
    }

    const functions = await prisma.$queryRaw<{ proname: string }[]>`
      SELECT p.proname
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'current_user_id'
    `;
    expect(functions).toHaveLength(1);
  });

  it('exposes the non-Prisma objects: exclusion constraint, partial unique index, tsvector/GIST indexes', async () => {
    const constraints = await prisma.$queryRaw<{ conname: string }[]>`
      SELECT conname FROM pg_constraint WHERE conname = 'tenancies_unit_no_overlap'
    `;
    expect(constraints).toHaveLength(1);

    const endDateCheck = await prisma.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conname = 'tenancies_end_date_check'
    `;
    expect(endDateCheck).toHaveLength(1);
    expect(endDateCheck[0]?.def).toContain('tenancy_status');
    expect(endDateCheck[0]?.def).toContain('completed');

    const indexes = await prisma.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
    `;
    const names = indexes.map((row) => row.indexname);
    expect(names).toEqual(
      expect.arrayContaining([
        'rental_applications_active_per_tenant_unit_idx',
        'listings_search_vector_idx',
        'listings_location_geometry_gist_idx',
        'listings_locality_trgm_idx',
        'listings_city_trgm_idx',
        'notifications_user_unread_idx',
      ]),
    );
  });

  it('has Phase 7 verification metadata, dispute columns and document enum', async () => {
    const columns = await prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          (table_name = 'profiles' AND column_name IN (
            'verification_document_type', 'verification_document_last4',
            'verification_submitted_at', 'verification_reviewed_at', 'verification_review_note'
          ))
          OR (table_name = 'tenancies' AND column_name IN ('disputed_at', 'dispute_reason'))
        )
    `;
    expect(columns).toHaveLength(7);

    const enumValues = await prisma.$queryRaw<{ label: string }[]>`
      SELECT e.enumlabel AS label
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'verification_document_type'
      ORDER BY e.enumsortorder
    `;
    expect(enumValues.map((row) => row.label)).toEqual(['aadhaar', 'pan', 'passport', 'driving_license']);

    const tenancyStatuses = await prisma.$queryRaw<{ label: string }[]>`
      SELECT e.enumlabel AS label
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'tenancy_status'
    `;
    expect(tenancyStatuses.map((row) => row.label)).toContain('disputed');
  });

  it('maintains location_geometry and search_vector when a listing is written', async () => {
    const suffix = randomUUID();
    const landlord = await prisma.user.create({
      data: { authUserId: randomUUID(), email: `db-test-${suffix}@rentok.local`, role: 'landlord' },
    });
    try {
      const listing = await prisma.listing.create({
        data: {
          landlordId: landlord.id,
          title: 'Spacious 2BHK near Indiranagar Metro',
          description: 'Well ventilated flat with covered parking and 24x7 water supply.',
          propertyType: 'flat',
          listingCategory: 'private_unit',
          addressLine: '12, 100 Feet Road',
          locality: 'Indiranagar',
          city: 'Bengaluru',
          district: 'Bengaluru Urban',
          state: 'Karnataka',
          postalCode: '560038',
          latitude: 12.9716,
          longitude: 77.6412,
          monthlyRentPaise: 3_500_000,
          furnishingStatus: 'semi_furnished',
          availableFrom: new Date('2026-02-01'),
          occupancyLimit: 4,
        },
      });

      const rows = await prisma.$queryRaw<
        { sv: string; lng: number; lat: number }[]
      >`SELECT search_vector::text AS sv, ST_X(location_geometry::geometry) AS lng, ST_Y(location_geometry::geometry) AS lat FROM listings WHERE id = ${listing.id}::uuid`;
      const row = rows[0];
      expect(row).toBeDefined();
      expect(row?.sv).toContain('indiranagar');
      expect(row?.sv).toContain('spacious');
      expect(row?.lng).toBeCloseTo(77.6412, 6);
      expect(row?.lat).toBeCloseTo(12.9716, 6);

      await expect(
        prisma.listing.create({
          data: {
            landlordId: landlord.id,
            title: 'Invalid postal code listing',
            description: 'Postal code check should reject this row.',
            propertyType: 'flat',
            listingCategory: 'private_unit',
            addressLine: '1 Test Street',
            locality: 'Test',
            city: 'Pune',
            district: 'Pune',
            state: 'Maharashtra',
            postalCode: '012345',
            latitude: 18.5204,
            longitude: 73.8567,
            monthlyRentPaise: 1_000_000,
            furnishingStatus: 'unfurnished',
            availableFrom: new Date('2026-02-01'),
            occupancyLimit: 1,
          },
        }),
      ).rejects.toThrow();

      await prisma.listing.delete({ where: { id: listing.id } });
    } finally {
      await prisma.user.delete({ where: { id: landlord.id } });
    }
  });
});
