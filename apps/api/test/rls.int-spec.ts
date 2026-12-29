import { randomUUID } from 'node:crypto';
import { type Prisma } from '@prisma/client';
import { AppConfigService } from '../src/common/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';

interface Fixtures {
  tenantAuthId: string;
  landlordAuthId: string;
  outsiderAuthId: string;
  tenantId: string;
  landlordId: string;
  outsiderId: string;
  listingId: string;
  pausedListingId: string;
  activeUnitId: string;
  activePhotoId: string;
  applicationId: string;
  tenancyId: string;
  rentRecordId: string;
}

function listingData(
  landlordId: string,
  status: 'active' | 'paused',
  overrides: { title: string; city?: string },
): {
  landlordId: string;
  title: string;
  description: string;
  propertyType: 'flat';
  listingCategory: 'private_unit';
  addressLine: string;
  locality: string;
  city: string;
  district: string;
  state: string;
  postalCode: string;
  latitude: number;
  longitude: number;
  monthlyRentPaise: bigint;
  furnishingStatus: 'furnished';
  availableFrom: Date;
  occupancyLimit: number;
  status: 'active' | 'paused';
  publishedAt: Date | null;
} {
  return {
    landlordId,
    title: overrides.title,
    description: 'Listing created for row-level security integration tests.',
    propertyType: 'flat',
    listingCategory: 'private_unit',
    addressLine: 'Flat 4B, Secret Residency',
    locality: 'Koramangala',
    city: overrides.city ?? 'Bengaluru',
    district: 'Bengaluru Urban',
    state: 'Karnataka',
    postalCode: '560034',
    latitude: 12.9352,
    longitude: 77.6245,
    monthlyRentPaise: 2_500_000n,
    furnishingStatus: 'furnished',
    availableFrom: new Date('2026-02-01'),
    occupancyLimit: 2,
    status,
    publishedAt: status === 'active' ? new Date() : null,
  };
}

async function asRole<T>(
  prisma: PrismaService,
  role: 'authenticated' | 'anon',
  claims: Record<string, unknown>,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
    await tx.$queryRaw`SELECT set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
    return fn(tx);
  });
}

describe('Row-level security policies (integration)', () => {
  let prisma: PrismaService;
  let fx: Fixtures;

  beforeAll(async () => {
    prisma = new PrismaService(new AppConfigService());
    const suffix = randomUUID();

    const tenant = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `rls-tenant-${suffix}@rentok.local`,
        role: 'tenant',
        profile: { create: { fullName: 'RLS Tenant' } },
      },
    });
    const landlord = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `rls-landlord-${suffix}@rentok.local`,
        role: 'landlord',
        profile: { create: { fullName: 'RLS Landlord' } },
      },
    });
    const listing = await prisma.listing.create({
      data: listingData(landlord.id, 'active', { title: 'RLS test listing' }),
    });
    const pausedListing = await prisma.listing.create({
      data: listingData(landlord.id, 'paused', { title: 'RLS paused listing', city: 'Pune' }),
    });
    const activeUnit = await prisma.rentableUnit.create({
      data: { listingId: listing.id, label: 'Room A', unitType: 'room' },
    });
    await prisma.rentableUnit.create({
      data: { listingId: pausedListing.id, label: 'Room A', unitType: 'room' },
    });
    const activePhoto = await prisma.listingPhoto.create({
      data: { listingId: listing.id, storagePath: `${listing.id}/active.webp`, displayOrder: 0 },
    });
    await prisma.listingPhoto.create({
      data: { listingId: pausedListing.id, storagePath: `${pausedListing.id}/paused.webp`, displayOrder: 0 },
    });
    await prisma.favorite.create({ data: { userId: tenant.id, listingId: listing.id } });

    const outsider = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `rls-outsider-${suffix}@rentok.local`,
        role: 'tenant',
        profile: { create: { fullName: 'RLS Visitor' } },
      },
    });
    const application = await prisma.rentalApplication.create({
      data: {
        listingId: listing.id,
        unitId: activeUnit.id,
        tenantId: tenant.id,
        landlordId: landlord.id,
        proposedMoveInDate: new Date('2026-02-01'),
        proposedDurationMonths: 11,
        proposedRentPaise: 2_500_000n,
        applicationStatus: 'accepted',
      },
    });
    const tenancy = await prisma.tenancy.create({
      data: {
        listingId: listing.id,
        unitId: activeUnit.id,
        tenantId: tenant.id,
        landlordId: landlord.id,
        applicationId: application.id,
        startDate: new Date('2026-02-01'),
        endDate: new Date('2027-01-01'),
        monthlyRentPaise: 2_500_000n,
        tenancyStatus: 'active',
      },
    });
    const rentRecord = await prisma.rentRecord.create({
      data: {
        tenancyId: tenancy.id,
        amountPaise: 2_500_000n,
        rentalPeriodStart: new Date('2026-02-01'),
        rentalPeriodEnd: new Date('2026-03-01'),
        paymentDate: new Date('2026-02-03'),
        paymentMethod: 'upi',
        reportedBy: tenant.id,
      },
    });

    fx = {
      tenantAuthId: tenant.authUserId,
      landlordAuthId: landlord.authUserId,
      outsiderAuthId: outsider.authUserId,
      tenantId: tenant.id,
      landlordId: landlord.id,
      outsiderId: outsider.id,
      listingId: listing.id,
      pausedListingId: pausedListing.id,
      activeUnitId: activeUnit.id,
      activePhotoId: activePhoto.id,
      applicationId: application.id,
      tenancyId: tenancy.id,
      rentRecordId: rentRecord.id,
    };
  });

  afterAll(async () => {
    await prisma.favorite.deleteMany({ where: { listingId: fx.listingId } });
    await prisma.rentRecord.deleteMany({ where: { id: fx.rentRecordId } });
    await prisma.tenancy.deleteMany({ where: { id: fx.tenancyId } });
    await prisma.rentalApplication.deleteMany({ where: { id: fx.applicationId } });
    await prisma.listing.deleteMany({ where: { id: { in: [fx.listingId, fx.pausedListingId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [fx.tenantId, fx.landlordId, fx.outsiderId] } } });
    await prisma.$disconnect();
  });

  it('denies anon any table access', async () => {
    await expect(
      asRole(prisma, 'anon', {}, (tx) => tx.$queryRaw`SELECT id FROM users`),
    ).rejects.toThrow(/permission denied/i);
  });

  it('lets authenticated users read only their own users row', async () => {
    const rows = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId, role: 'authenticated' }, (tx) =>
      tx.$queryRaw<{ id: string }[]>`SELECT id FROM users`,
    );
    expect(rows.map((row) => row.id)).toEqual([fx.tenantId]);
  });

  it('lets authenticated users read only their own profiles row', async () => {
    const own = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
      tx.$queryRaw<{ user_id: string }[]>`SELECT user_id FROM profiles`,
    );
    expect(own.map((row) => row.user_id)).toEqual([fx.tenantId]);

    const other = await asRole(prisma, 'authenticated', { sub: fx.landlordAuthId }, (tx) =>
      tx.$queryRaw<{ user_id: string }[]>`SELECT user_id FROM profiles`,
    );
    expect(other.map((row) => row.user_id)).toEqual([fx.landlordId]);
  });

  it('returns no rows for an authenticated token with no matching user', async () => {
    const rows = await asRole(prisma, 'authenticated', { sub: randomUUID(), role: 'authenticated' }, (tx) =>
      tx.$queryRaw<{ id: string }[]>`SELECT id FROM users`,
    );
    expect(rows).toHaveLength(0);
  });

  it('scopes favorites to the owner', async () => {
    const own = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
      tx.$queryRaw<{ listing_id: string }[]>`SELECT listing_id FROM favorites`,
    );
    expect(own.map((row) => row.listing_id)).toEqual([fx.listingId]);

    const other = await asRole(prisma, 'authenticated', { sub: fx.landlordAuthId }, (tx) =>
      tx.$queryRaw<{ listing_id: string }[]>`SELECT listing_id FROM favorites`,
    );
    expect(other).toHaveLength(0);
  });

  it('exposes active listings only through the curated public_listings view (no address, rounded coordinates)', async () => {
    const listings = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
      tx.$queryRaw<Record<string, unknown>[]>`SELECT * FROM public_listings`,
    );
    expect(listings).toHaveLength(1);
    const visible = listings[0];
    expect(visible).toBeDefined();
    expect(visible?.id).toBe(fx.listingId);
    expect(visible?.address_line).toBeUndefined();
    expect(visible?.approximate_latitude).toBeCloseTo(12.935, 5);
    expect(visible?.approximate_longitude).toBeCloseTo(77.625, 5);

    const photos = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
      tx.$queryRaw<{ id: string; listing_id: string; storage_path: string }[]>`SELECT * FROM public_listing_photos`,
    );
    expect(photos.map((photo) => photo.id)).toEqual([fx.activePhotoId]);
    expect(photos[0]?.listing_id).toBe(fx.listingId);
    expect(photos.some((photo) => photo.listing_id === fx.pausedListingId)).toBe(false);

    const units = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
      tx.$queryRaw<{ id: string; listing_id: string }[]>`SELECT * FROM public_rentable_units`,
    );
    expect(units.map((unit) => unit.id)).toEqual([fx.activeUnitId]);
    expect(units[0]?.listing_id).toBe(fx.listingId);

    await expect(
      asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) => tx.$queryRaw`SELECT id FROM listings`),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) => tx.$queryRaw`SELECT id FROM listing_photos`),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) => tx.$queryRaw`SELECT id FROM rentable_units`),
    ).rejects.toThrow(/permission denied/i);
  });

  it('denies anon reads of the curated marketplace views', async () => {
    await expect(
      asRole(prisma, 'anon', {}, (tx) => tx.$queryRaw`SELECT id FROM public_listings`),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      asRole(prisma, 'anon', {}, (tx) => tx.$queryRaw`SELECT id FROM public_listing_photos`),
    ).rejects.toThrow(/permission denied/i);
  });

  it('makes public profiles readable but hides email and phone', async () => {
    const profiles = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
      tx.$queryRaw<Record<string, unknown>[]>`SELECT * FROM public_profiles ORDER BY full_name`,
    );
    expect(profiles.map((row) => row.full_name)).toEqual(['RLS Landlord', 'RLS Tenant', 'RLS Visitor']);
    expect(profiles[0]?.email).toBeUndefined();
    expect(profiles[0]?.phone).toBeUndefined();
  });

  it('scopes tenancies and rent records to the tenant and landlord participants', async () => {
    const idsFor = async (sub: string, table: 'tenancies' | 'rent_records'): Promise<string[]> => {
      const rows = await asRole(prisma, 'authenticated', { sub }, (tx) =>
        table === 'tenancies'
          ? tx.$queryRaw<{ id: string }[]>`SELECT id FROM tenancies`
          : tx.$queryRaw<{ id: string }[]>`SELECT id FROM rent_records`,
      );
      return rows.map((row) => row.id);
    };

    expect(await idsFor(fx.tenantAuthId, 'tenancies')).toEqual([fx.tenancyId]);
    expect(await idsFor(fx.landlordAuthId, 'tenancies')).toEqual([fx.tenancyId]);
    expect(await idsFor(fx.outsiderAuthId, 'tenancies')).toEqual([]);

    expect(await idsFor(fx.tenantAuthId, 'rent_records')).toEqual([fx.rentRecordId]);
    expect(await idsFor(fx.landlordAuthId, 'rent_records')).toEqual([fx.rentRecordId]);
    expect(await idsFor(fx.outsiderAuthId, 'rent_records')).toEqual([]);

    await expect(
      asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
        tx.$executeRaw`UPDATE tenancies SET tenancy_status = 'terminated' WHERE id = ${fx.tenancyId}::uuid`,
      ),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      asRole(prisma, 'anon', {}, (tx) => tx.$queryRaw`SELECT id FROM tenancies`),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      asRole(prisma, 'anon', {}, (tx) => tx.$queryRaw`SELECT id FROM rent_records`),
    ).rejects.toThrow(/permission denied/i);
  });

  it('blocks direct reads of audit logs and direct writes from authenticated clients', async () => {
    await expect(
      asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) => tx.$queryRaw`SELECT id FROM audit_logs`),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
        tx.$executeRaw`INSERT INTO favorites (user_id, listing_id) VALUES (${fx.landlordId}::uuid, ${fx.listingId}::uuid)`,
      ),
    ).rejects.toThrow(/permission denied/i);
  });
});
