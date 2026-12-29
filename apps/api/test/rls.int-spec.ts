import { randomUUID } from 'node:crypto';
import { type Prisma } from '@prisma/client';
import { AppConfigService } from '../src/common/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';

interface Fixtures {
  tenantAuthId: string;
  landlordAuthId: string;
  tenantId: string;
  landlordId: string;
  listingId: string;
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
      data: {
        landlordId: landlord.id,
        title: 'RLS test listing',
        description: 'Listing created for row-level security integration tests.',
        propertyType: 'flat',
        listingCategory: 'private_unit',
        addressLine: 'Flat 4B, Secret Residency',
        locality: 'Koramangala',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        postalCode: '560034',
        latitude: 12.9352,
        longitude: 77.6245,
        monthlyRentPaise: 2_500_000,
        furnishingStatus: 'furnished',
        availableFrom: new Date('2026-02-01'),
        occupancyLimit: 2,
        status: 'active',
        publishedAt: new Date(),
      },
    });
    await prisma.favorite.create({ data: { userId: tenant.id, listingId: listing.id } });

    fx = {
      tenantAuthId: tenant.authUserId,
      landlordAuthId: landlord.authUserId,
      tenantId: tenant.id,
      landlordId: landlord.id,
      listingId: listing.id,
    };
  });

  afterAll(async () => {
    await prisma.favorite.deleteMany({ where: { listingId: fx.listingId } });
    await prisma.listing.deleteMany({ where: { id: fx.listingId } });
    await prisma.user.deleteMany({ where: { id: { in: [fx.tenantId, fx.landlordId] } } });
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
    expect(visible?.approximate_latitude).toBeCloseTo(12.94, 5);
    expect(visible?.approximate_longitude).toBeCloseTo(77.62, 5);

    const photos = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
      tx.$queryRaw`SELECT * FROM public_listing_photos`,
    );
    expect(photos).toHaveLength(0);

    await expect(
      asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) => tx.$queryRaw`SELECT id FROM listings`),
    ).rejects.toThrow(/permission denied/i);
  });

  it('makes public profiles readable but hides email and phone', async () => {
    const profiles = await asRole(prisma, 'authenticated', { sub: fx.tenantAuthId }, (tx) =>
      tx.$queryRaw<Record<string, unknown>[]>`SELECT * FROM public_profiles ORDER BY full_name`,
    );
    expect(profiles.map((row) => row.full_name)).toEqual(['RLS Landlord', 'RLS Tenant']);
    expect(profiles[0]?.email).toBeUndefined();
    expect(profiles[0]?.phone).toBeUndefined();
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
