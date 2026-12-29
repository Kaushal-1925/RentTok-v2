import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { type Server } from 'node:http';
import { resolve } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type {
  FurnishingStatus,
  ListingCategory,
  ListingStatus,
  Prisma,
  PropertyType,
  TenancyStatus,
  UnitType,
  UserRole,
} from '@prisma/client';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { AppConfigService } from '../src/common/config/app-config.service';
import { LISTING_PHOTO_BUCKET, variantPath } from '../src/listings/photo-validation';
import { PrismaService } from '../src/prisma/prisma.service';
import { StorageService } from '../src/storage';

jest.setTimeout(120000);

const API = '/api/v1';

interface Envelope<T> {
  data: T;
  meta?: { next_cursor: string | null; has_more: boolean; limit?: number };
}

interface ErrorDetail {
  field?: string;
  code?: string;
  issue?: string;
}

interface ApiError {
  error: { code: string; message: string; details?: ErrorDetail[] };
}

interface PhotoDto {
  id: string;
  listing_id: string;
  url: string;
  thumb_url: string;
  medium_url: string;
  display_order: number;
}

interface UnitDto {
  id: string;
  label: string;
  unit_type: UnitType;
  monthly_rent_override_paise: number | null;
  effective_rent_paise: number;
  occupancy_limit: number | null;
  is_active: boolean;
}

interface ListingDto {
  id: string;
  title: string;
  status: ListingStatus;
  address_line?: string;
  latitude?: number;
  longitude?: number;
  approx_latitude: number;
  approx_longitude: number;
  monthly_rent_paise: number;
  available_from: string;
  requires_review?: boolean;
  rejection_reason?: string | null;
  views_count?: number;
  favorites_count?: number;
  published_at: string | null;
  photos: PhotoDto[];
  units: UnitDto[];
  landlord: { id: string; full_name: string };
  distance_km?: number;
  [key: string]: unknown;
}

interface AvailabilityDto {
  listing_id: string;
  status: ListingStatus;
  available_from: string;
  units: {
    unit_id: string;
    label: string;
    unit_type: UnitType;
    is_available: boolean;
    next_available_date: string | null;
    effective_rent_paise: number;
  }[];
}

interface FavoriteDto extends ListingDto {
  favorited_at: string;
  is_available: boolean;
}

interface Actor {
  id: string;
  authUserId: string;
  email: string;
  token: string;
}

interface Actors {
  owner: Actor;
  otherOwner: Actor;
  tenant: Actor;
  tenant2: Actor;
  admin: Actor;
  suspended: Actor;
}

interface CreateListingBody {
  title: string;
  description: string;
  property_type: string;
  listing_category: string;
  address_line: string;
  locality: string;
  landmark?: string;
  city: string;
  district: string;
  state: string;
  postal_code: string;
  latitude: number;
  longitude: number;
  monthly_rent_paise: number;
  security_deposit_paise?: number;
  maintenance_charge_paise?: number;
  maintenance_frequency?: string;
  bedrooms?: number;
  bathrooms?: number;
  furnishing_status: string;
  floor_number?: number;
  total_floors?: number;
  area_sqft?: number;
  amenities?: string[];
  house_rules?: string;
  tenant_preferences?: { preferred_tenant_types?: string[]; notes?: string } | null;
  available_from: string;
  minimum_stay_months?: number;
  occupancy_limit: number;
  utilities_included?: boolean;
  utilities_notes?: string;
  units?: { label: string; unit_type: string; monthly_rent_override_paise?: number; occupancy_limit?: number }[];
}

interface DbListingOptions {
  landlordId: string;
  title: string;
  status: ListingStatus;
  city?: string;
  locality?: string;
  postalCode?: string;
  latitude?: number;
  longitude?: number;
  monthlyRentPaise?: bigint;
  propertyType?: PropertyType;
  listingCategory?: ListingCategory;
  furnishingStatus?: FurnishingStatus;
  bedrooms?: number | null;
  amenities?: string[];
  tenantPreferences?: Prisma.InputJsonValue;
  availableFrom?: Date;
  createdAt?: Date;
  description?: string;
  publishedAt?: Date | null;
  requiresReview?: boolean;
  units?: {
    label: string;
    unitType: UnitType;
    monthlyRentOverridePaise?: bigint | null;
    occupancyLimit?: number | null;
    isActive?: boolean;
  }[];
  photoPaths?: string[];
}

type DbListing = Prisma.ListingGetPayload<{ include: { units: true; photos: true } }>;

interface UploadFile {
  buffer: Buffer;
  filename: string;
  contentType: string;
}

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

function first<T>(items: T[], message = 'Expected at least one item'): T {
  const item = items[0];
  if (item === undefined) {
    throw new Error(message);
  }
  return item;
}

function idsOf(response: request.Response): string[] {
  return (response.body as Envelope<ListingDto[]>).data.map((item) => item.id);
}

function errorOf(response: request.Response): ApiError['error'] {
  return (response.body as ApiError).error;
}

function pathOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

describe('Marketplace: listings, photos, moderation, search, favorites and admin (integration)', () => {
  let app: INestApplication;
  let server: Server;
  let prisma: PrismaService;
  let storage: StorageService;
  let config: AppConfigService;

  const suffix = randomUUID().slice(0, 8);
  const token = `zx${suffix}`;
  const searchCity = `TestCity ${suffix}`;
  const today = new Date(`${isoDate(new Date())}T00:00:00.000Z`);
  const lockedEndDate = new Date(today.getTime() + 30 * 24 * 60 * 60 * 1000);
  const expectedFreeDate = isoDate(new Date(lockedEndDate.getTime() + 24 * 60 * 60 * 1000));

  let actors: Actors;
  let jpegPhoto: Buffer;
  let pngPhoto: Buffer;

  let listingAId = '';
  let listingBId = '';
  let emptyDraftId = '';
  let photo1Id = '';
  let photo1PublicUrl = '';

  let availabilityListingId = '';
  let lockedUnitId = '';
  let freeUnitId = '';
  let openEndedUnitId = '';
  let suspendedListingId = '';
  let activeNoHistoryId = '';
  let pendingAppListingId = '';
  let historyDraftId = '';
  let rentedListingId = '';
  let adminArchiveId = '';

  let searchListingIds: { s1: string; s2: string; s3: string; s4: string; s5: string; s6: string } = {
    s1: '',
    s2: '',
    s3: '',
    s4: '',
    s5: '',
    s6: '',
  };

  async function get(path: string, tokenValue?: string): Promise<request.Response> {
    const req = request(server).get(path);
    if (tokenValue !== undefined) {
      req.set('authorization', `Bearer ${tokenValue}`);
    }
    return req;
  }

  async function post(path: string, tokenValue: string | undefined, payload?: unknown): Promise<request.Response> {
    const req = request(server).post(path);
    if (tokenValue !== undefined) {
      req.set('authorization', `Bearer ${tokenValue}`);
    }
    return payload === undefined ? req : req.send(payload as object);
  }

  async function patch(path: string, tokenValue: string, payload: unknown): Promise<request.Response> {
    return request(server).patch(path).set('authorization', `Bearer ${tokenValue}`).send(payload as object);
  }

  async function del(path: string, tokenValue: string): Promise<request.Response> {
    return request(server).delete(path).set('authorization', `Bearer ${tokenValue}`);
  }

  async function uploadPhoto(
    listingId: string,
    tokenValue: string,
    file: UploadFile,
    displayOrder?: number,
  ): Promise<request.Response> {
    let req = request(server)
      .post(`${API}/listings/${listingId}/photos`)
      .set('authorization', `Bearer ${tokenValue}`);
    if (displayOrder !== undefined) {
      req = req.field('display_order', String(displayOrder));
    }
    return req.attach('file', file.buffer, { filename: file.filename, contentType: file.contentType });
  }

  async function createActor(role: UserRole, fullName: string, accountStatus: 'active' | 'suspended' = 'active'): Promise<Actor> {
    const user = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `mkt-${role}-${randomUUID().slice(0, 8)}@rentok.local`,
        role,
        accountStatus,
        profile: { create: { fullName } },
      },
    });
    const jwt = new JwtService({ secret: config.supabaseJwtSecret });
    const signed = jwt.sign(
      {
        sub: user.authUserId,
        aud: config.supabaseJwtAudience,
        role: 'authenticated',
        email: user.email,
      },
      { expiresIn: '1h' },
    );
    return { id: user.id, authUserId: user.authUserId, email: user.email, token: signed };
  }

  function payload(overrides: Partial<CreateListingBody> = {}): CreateListingBody {
    return {
      title: `Sunny 2BHK near metro ${suffix}`,
      description: `A bright and spacious two bedroom apartment with lift and covered parking. Ref ${suffix}.`,
      property_type: 'flat',
      listing_category: 'private_unit',
      address_line: 'Flat 4B, Secret Residency, 12th Main',
      locality: 'Indiranagar',
      landmark: 'Near Metro Station',
      city: 'Bengaluru',
      district: 'Bengaluru Urban',
      state: 'Karnataka',
      postal_code: '560038',
      latitude: 12.97164,
      longitude: 77.64124,
      monthly_rent_paise: 3_500_000,
      security_deposit_paise: 7_000_000,
      maintenance_charge_paise: 250_000,
      maintenance_frequency: 'monthly',
      bedrooms: 2,
      bathrooms: 2,
      furnishing_status: 'semi_furnished',
      floor_number: 2,
      total_floors: 4,
      area_sqft: 1050,
      amenities: ['covered_parking', 'lift'],
      house_rules: 'No smoking indoors.',
      tenant_preferences: { preferred_tenant_types: ['family'], notes: 'Long-term tenants only' },
      available_from: '2026-03-01',
      minimum_stay_months: 11,
      occupancy_limit: 4,
      utilities_included: false,
      utilities_notes: 'Billed at actuals.',
      ...overrides,
    };
  }

  async function createDbListing(options: DbListingOptions): Promise<DbListing> {
    return prisma.listing.create({
      data: {
        landlordId: options.landlordId,
        title: options.title,
        description: options.description ?? `Seeded marketplace integration listing ${suffix}.`,
        propertyType: options.propertyType ?? 'flat',
        listingCategory: options.listingCategory ?? 'private_unit',
        addressLine: 'Flat 4B, Secret Residency, 12th Main',
        locality: options.locality ?? 'Indiranagar',
        landmark: 'Near Metro Station',
        city: options.city ?? 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        postalCode: options.postalCode ?? '560038',
        latitude: options.latitude ?? 12.9716,
        longitude: options.longitude ?? 77.6412,
        monthlyRentPaise: options.monthlyRentPaise ?? 2_500_000n,
        securityDepositPaise: options.monthlyRentPaise === undefined ? 5_000_000n : options.monthlyRentPaise * 2n,
        maintenanceChargePaise: 0n,
        bedrooms: options.bedrooms === undefined ? 2 : options.bedrooms,
        bathrooms: 2,
        furnishingStatus: options.furnishingStatus ?? 'semi_furnished',
        amenities: options.amenities ?? ['lift'],
        ...(options.tenantPreferences !== undefined ? { tenantPreferences: options.tenantPreferences } : {}),
        availableFrom: options.availableFrom ?? new Date('2026-01-01T00:00:00.000Z'),
        minimumStayMonths: 6,
        occupancyLimit: 4,
        utilitiesIncluded: false,
        status: options.status,
        publishedAt:
          options.publishedAt === undefined ? (options.status === 'active' ? new Date() : null) : options.publishedAt,
        requiresReview: options.requiresReview ?? false,
        ...(options.createdAt ? { createdAt: options.createdAt } : {}),
        ...(options.units
          ? {
              units: {
                create: options.units.map((unit) => ({
                  label: unit.label,
                  unitType: unit.unitType,
                  monthlyRentOverridePaise: unit.monthlyRentOverridePaise ?? null,
                  occupancyLimit: unit.occupancyLimit ?? null,
                  isActive: unit.isActive ?? true,
                })),
              },
            }
          : {}),
        ...(options.photoPaths
          ? {
              photos: {
                create: options.photoPaths.map((storagePath, index) => ({ storagePath, displayOrder: index })),
              },
            }
          : {}),
      },
      include: { units: true, photos: true },
    });
  }

  async function createApplication(listingId: string, unitId: string, tenantId: string, landlordId: string) {
    return prisma.rentalApplication.create({
      data: {
        listingId,
        unitId,
        tenantId,
        landlordId,
        proposedMoveInDate: today,
        proposedDurationMonths: 6,
        proposedRentPaise: 2_000_000n,
        applicationStatus: 'accepted',
      },
    });
  }

  async function createTenancy(options: {
    listingId: string;
    unitId: string;
    tenantId: string;
    landlordId: string;
    tenancyStatus: TenancyStatus;
    endDate: Date | null;
    startDate?: Date;
  }) {
    const application = await createApplication(options.listingId, options.unitId, options.tenantId, options.landlordId);
    return prisma.tenancy.create({
      data: {
        listingId: options.listingId,
        unitId: options.unitId,
        tenantId: options.tenantId,
        landlordId: options.landlordId,
        applicationId: application.id,
        startDate: options.startDate ?? today,
        endDate: options.endDate,
        monthlyRentPaise: 2_000_000n,
        tenancyStatus: options.tenancyStatus,
      },
    });
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();

    server = httpServer(app);
    prisma = app.get(PrismaService);
    storage = app.get(StorageService);
    config = app.get(AppConfigService);

    actors = {
      owner: await createActor('landlord', 'Owner One'),
      otherOwner: await createActor('landlord', 'Owner Two'),
      tenant: await createActor('tenant', 'Tenant One'),
      tenant2: await createActor('tenant', 'Tenant Two'),
      admin: await createActor('admin', 'Admin One'),
      suspended: await createActor('landlord', 'Suspended Owner', 'suspended'),
    };

    jpegPhoto = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 180, g: 120, b: 60 } } })
      .jpeg()
      .toBuffer();
    pngPhoto = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 40, g: 90, b: 200 } } })
      .png()
      .toBuffer();
  });

  afterAll(async () => {
    if (prisma && actors) {
      const userIds = [
        actors.owner.id,
        actors.otherOwner.id,
        actors.tenant.id,
        actors.tenant2.id,
        actors.admin.id,
        actors.suspended.id,
      ];
      const listings = await prisma.listing.findMany({
        where: { landlordId: { in: userIds } },
        select: { id: true },
      });
      const listingIds = listings.map((listing) => listing.id);
      await prisma.tenancy.deleteMany({
        where: { OR: [{ listingId: { in: listingIds } }, { tenantId: { in: userIds } }] },
      });
      await prisma.rentalApplication.deleteMany({
        where: { OR: [{ listingId: { in: listingIds } }, { tenantId: { in: userIds } }] },
      });
      await prisma.favorite.deleteMany({
        where: { OR: [{ listingId: { in: listingIds } }, { userId: { in: userIds } }] },
      });
      await prisma.listing.deleteMany({ where: { id: { in: listingIds } } });
      await prisma.auditLog.deleteMany({
        where: { OR: [{ actorId: { in: userIds } }, { resourceId: { in: listingIds } }] },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      for (const listingId of listingIds) {
        await rm(resolve(process.cwd(), config.storageLocalDir, LISTING_PHOTO_BUCKET, listingId), {
          recursive: true,
          force: true,
        });
      }
    }
    if (app) {
      await app.close();
    }
  });

  describe('listing creation and ownership', () => {
    it('rejects anonymous and non-landlord listing creation', async () => {
      const anonymous = await post(`${API}/listings`, undefined, payload());
      expect(anonymous.status).toBe(401);
      expect(errorOf(anonymous).code).toBe('UNAUTHORIZED');

      const tenant = await post(`${API}/listings`, actors.tenant.token, payload());
      expect(tenant.status).toBe(403);
      expect(errorOf(tenant).code).toBe('FORBIDDEN');
    });

    it('creates a draft shared-space listing with a default room unit and exact owner fields', async () => {
      const res = await post(
        `${API}/listings`,
        actors.owner.token,
        payload({
          title: `Cozy single room near metro ${suffix}`,
          property_type: 'single_room',
          listing_category: 'shared_space',
          monthly_rent_paise: 1_500_000,
          security_deposit_paise: 3_000_000,
          bedrooms: 1,
          bathrooms: 1,
          occupancy_limit: 1,
          tenant_preferences: { preferred_tenant_types: ['working_professional'] },
        }),
      );
      expect(res.status).toBe(201);
      const listing = (res.body as Envelope<ListingDto>).data;
      listingAId = listing.id;

      expect(listing.status).toBe('draft');
      expect(listing.published_at).toBeNull();
      expect(listing.photos).toEqual([]);
      expect(listing.units).toHaveLength(1);
      expect(listing.units[0]).toMatchObject({
        label: 'Default',
        unit_type: 'room',
        monthly_rent_override_paise: null,
        effective_rent_paise: 1_500_000,
        occupancy_limit: null,
        is_active: true,
      });
      expect(listing.address_line).toBe('Flat 4B, Secret Residency, 12th Main');
      expect(listing.latitude).toBe(12.97164);
      expect(listing.longitude).toBe(77.64124);
      expect(listing.approx_latitude).toBe(12.972);
      expect(listing.approx_longitude).toBe(77.641);
      expect(listing.views_count).toBe(0);
      expect(listing.favorites_count).toBe(0);
      expect(listing.requires_review).toBe(false);
      expect(listing.rejection_reason).toBeNull();
      expect(listing.landlord).toMatchObject({ id: actors.owner.id, full_name: 'Owner One' });
      expect(listing.available_from).toBe('2026-03-01');
    });

    it('validates payloads, dates, duplicate unit labels and amenities', async () => {
      const missing = await post(`${API}/listings`, actors.owner.token, { title: 'x' });
      expect(missing.status).toBe(400);
      expect(errorOf(missing).code).toBe('VALIDATION_ERROR');

      const badPostal = await post(`${API}/listings`, actors.owner.token, payload({ postal_code: '5600' }));
      expect(badPostal.status).toBe(400);
      expect(errorOf(badPostal).details?.some((detail) => detail.field === 'postal_code')).toBe(true);

      const badAmenity = await post(`${API}/listings`, actors.owner.token, payload({ amenities: ['helipad'] }));
      expect(badAmenity.status).toBe(400);
      expect(errorOf(badAmenity).details?.some((detail) => detail.field === 'amenities')).toBe(true);

      const badDate = await post(`${API}/listings`, actors.owner.token, payload({ available_from: '2026-02-31' }));
      expect(badDate.status).toBe(400);
      expect(errorOf(badDate).code).toBe('VALIDATION_ERROR');
      expect(errorOf(badDate).details?.[0]?.field).toBe('available_from');

      const duplicateLabels = await post(
        `${API}/listings`,
        actors.owner.token,
        payload({
          listing_category: 'shared_space',
          property_type: 'shared_flat',
          units: [
            { label: 'Room A', unit_type: 'room' },
            { label: 'Room A', unit_type: 'room' },
          ],
        }),
      );
      expect(duplicateLabels.status).toBe(400);
      expect(errorOf(duplicateLabels).details?.[0]).toMatchObject({ field: 'units', code: 'duplicate_label' });
    });

    it('creates a listing with explicit units and computes effective rents from overrides', async () => {
      const res = await post(
        `${API}/listings`,
        actors.owner.token,
        payload({
          title: `Shared flat with two rooms ${suffix}`,
          property_type: 'shared_flat',
          listing_category: 'shared_space',
          monthly_rent_paise: 2_000_000,
          security_deposit_paise: 2_000_000,
          occupancy_limit: 2,
          units: [
            { label: 'Room B', unit_type: 'room', occupancy_limit: 2 },
            { label: 'Room A', unit_type: 'room', monthly_rent_override_paise: 1_200_000, occupancy_limit: 1 },
          ],
        }),
      );
      expect(res.status).toBe(201);
      const listing = (res.body as Envelope<ListingDto>).data;
      listingBId = listing.id;
      expect(listing.units.map((unit) => unit.label)).toEqual(['Room A', 'Room B']);
      expect(listing.units.map((unit) => unit.effective_rent_paise)).toEqual([1_200_000, 2_000_000]);
      expect(listing.units.map((unit) => unit.occupancy_limit)).toEqual([1, 2]);
    });

    it('hides drafts from other callers while owners and admins get the private DTO', async () => {
      const anonymous = await get(`${API}/listings/${listingAId}`);
      expect(anonymous.status).toBe(404);
      expect(errorOf(anonymous).code).toBe('NOT_FOUND');

      const tenant = await get(`${API}/listings/${listingAId}`, actors.tenant.token);
      expect(tenant.status).toBe(404);

      const otherOwner = await get(`${API}/listings/${listingAId}`, actors.otherOwner.token);
      expect(otherOwner.status).toBe(404);

      const owner = await get(`${API}/listings/${listingAId}`, actors.owner.token);
      expect(owner.status).toBe(200);
      expect((owner.body as Envelope<ListingDto>).data.address_line).toBe('Flat 4B, Secret Residency, 12th Main');

      const admin = await get(`${API}/listings/${listingAId}`, actors.admin.token);
      expect(admin.status).toBe(200);
      expect((admin.body as Envelope<ListingDto>).data.address_line).toBeDefined();

      const malformed = await get(`${API}/listings/not-a-uuid`);
      expect(malformed.status).toBe(400);
      expect(errorOf(malformed).code).toBe('VALIDATION_ERROR');

      const unknown = await get(`${API}/listings/${randomUUID()}`);
      expect(unknown.status).toBe(404);
    });

    it('rejects update, status and delete actions on listings the caller does not own', async () => {
      const otherPatch = await patch(`${API}/listings/${listingAId}`, actors.otherOwner.token, { title: 'Hijacked title' });
      expect(otherPatch.status).toBe(404);

      const tenantPatch = await patch(`${API}/listings/${listingAId}`, actors.tenant.token, { title: 'Hijacked title' });
      expect(tenantPatch.status).toBe(404);

      const otherSubmit = await patch(`${API}/listings/${listingAId}/status`, actors.otherOwner.token, {
        action: 'submit',
      });
      expect(otherSubmit.status).toBe(404);

      const tenantSubmit = await patch(`${API}/listings/${listingAId}/status`, actors.tenant.token, {
        action: 'submit',
      });
      expect(tenantSubmit.status).toBe(404);

      const otherDelete = await del(`${API}/listings/${listingAId}`, actors.otherOwner.token);
      expect(otherDelete.status).toBe(404);
    });
  });

  describe('photo uploads', () => {
    it('requires a file and rejects non-images, spoofed and corrupt content', async () => {
      const noFile = await request(server)
        .post(`${API}/listings/${listingAId}/photos`)
        .set('authorization', `Bearer ${actors.owner.token}`);
      expect(noFile.status).toBe(400);
      expect(errorOf(noFile).details?.[0]).toMatchObject({ field: 'file', code: 'required' });

      const text = await uploadPhoto(listingAId, actors.owner.token, {
        buffer: Buffer.from('definitely not an image'),
        filename: 'notes.txt',
        contentType: 'text/plain',
      });
      expect(text.status).toBe(415);
      expect(errorOf(text).code).toBe('UNSUPPORTED_MEDIA_TYPE');

      const gif = await uploadPhoto(listingAId, actors.owner.token, {
        buffer: Buffer.from('GIF89a0100000000', 'binary'),
        filename: 'anim.gif',
        contentType: 'image/gif',
      });
      expect(gif.status).toBe(415);

      const spoofed = await uploadPhoto(listingAId, actors.owner.token, {
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        filename: 'photo.jpg',
        contentType: 'image/jpeg',
      });
      expect(spoofed.status).toBe(415);

      const corrupt = await uploadPhoto(listingAId, actors.owner.token, {
        buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 7)]),
        filename: 'broken.jpg',
        contentType: 'image/jpeg',
      });
      expect(corrupt.status).toBe(415);
      expect(errorOf(corrupt).code).toBe('UNSUPPORTED_MEDIA_TYPE');

      const unknownListing = await uploadPhoto(randomUUID(), actors.owner.token, {
        buffer: jpegPhoto,
        filename: 'photo.jpg',
        contentType: 'image/jpeg',
      });
      expect(unknownListing.status).toBe(404);
    });

    it('stores processed WebP variants, serves them publicly and records display order', async () => {
      const res = await uploadPhoto(listingAId, actors.owner.token, {
        buffer: jpegPhoto,
        filename: 'living-room.jpg',
        contentType: 'image/jpeg',
      });
      expect(res.status).toBe(201);
      const photo = (res.body as Envelope<PhotoDto>).data;
      photo1Id = photo.id;
      photo1PublicUrl = photo.url;

      expect(photo.listing_id).toBe(listingAId);
      expect(photo.display_order).toBe(0);
      expect(photo.url).toContain(`/api/v1/files/public/listing-photos/${listingAId}/${photo.id}.webp`);
      expect(photo.medium_url).toContain(`/${photo.id}_medium.webp`);
      expect(photo.thumb_url).toContain(`/${photo.id}_thumb.webp`);

      const row = await prisma.listingPhoto.findUniqueOrThrow({ where: { id: photo.id } });
      expect(row.storagePath).toBe(`${listingAId}/${photo.id}.webp`);

      for (const variant of ['full', 'medium', 'thumb'] as const) {
        const stored = await storage.readObject(LISTING_PHOTO_BUCKET, variantPath(row.storagePath, variant));
        expect(stored).not.toBeNull();
        expect(first([stored as Buffer]).subarray(0, 4).toString('ascii')).toBe('RIFF');
        expect(first([stored as Buffer]).subarray(8, 12).toString('ascii')).toBe('WEBP');
      }

      const served = await request(server).get(pathOf(photo.url)).buffer(true);
      expect(served.status).toBe(200);
      expect(String(served.headers['content-type'])).toContain('image/webp');
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(String(served.headers['cache-control'])).toContain('max-age=86400');
      expect(Buffer.isBuffer(served.body)).toBe(true);
      expect((served.body as Buffer).subarray(0, 4).toString('ascii')).toBe('RIFF');

      const thumb = await request(server).get(pathOf(photo.thumb_url)).buffer(true);
      expect(thumb.status).toBe(200);
      const meta = await sharp(thumb.body as Buffer).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(400);
    });

    it('appends display order, rejects conflicts and allows explicit order via multipart field', async () => {
      const appended = await uploadPhoto(listingAId, actors.owner.token, {
        buffer: pngPhoto,
        filename: 'balcony.png',
        contentType: 'image/png',
      });
      expect(appended.status).toBe(201);
      expect((appended.body as Envelope<PhotoDto>).data.display_order).toBe(1);

      const conflict = await uploadPhoto(
        listingAId,
        actors.owner.token,
        { buffer: pngPhoto, filename: 'dupe.png', contentType: 'image/png' },
        1,
      );
      expect(conflict.status).toBe(409);
      expect(errorOf(conflict).details?.[0]).toMatchObject({ field: 'display_order', code: 'ALREADY_EXISTS' });

      const explicit = await uploadPhoto(
        listingAId,
        actors.owner.token,
        { buffer: pngPhoto, filename: 'kitchen.png', contentType: 'image/png' },
        5,
      );
      expect(explicit.status).toBe(201);
      const explicitPhoto = (explicit.body as Envelope<PhotoDto>).data;
      expect(explicitPhoto.display_order).toBe(5);

      const explicitRow = await prisma.listingPhoto.findUniqueOrThrow({ where: { id: explicitPhoto.id } });
      const removed = await del(`${API}/listings/${listingAId}/photos/${explicitPhoto.id}`, actors.owner.token);
      expect(removed.status).toBe(204);
      await expect(prisma.listingPhoto.findUnique({ where: { id: explicitPhoto.id } })).resolves.toBeNull();
      for (const variant of ['full', 'medium', 'thumb'] as const) {
        await expect(
          storage.readObject(LISTING_PHOTO_BUCKET, variantPath(explicitRow.storagePath, variant)),
        ).resolves.toBeNull();
      }
      const gone = await request(server).get(pathOf(explicitPhoto.url));
      expect(gone.status).toBe(404);

      const removeAgain = await del(`${API}/listings/${listingAId}/photos/${explicitPhoto.id}`, actors.owner.token);
      expect(removeAgain.status).toBe(404);

      const otherOwnerRemove = await del(`${API}/listings/${listingAId}/photos/${photo1Id}`, actors.otherOwner.token);
      expect(otherOwnerRemove.status).toBe(404);
    });

    it('enforces the 15 photo limit per listing', async () => {
      const full = await post(
        `${API}/listings`,
        actors.owner.token,
        payload({ title: `Fifteen photo listing ${suffix}` }),
      );
      expect(full.status).toBe(201);
      const fullId = (full.body as Envelope<ListingDto>).data.id;
      await prisma.listingPhoto.createMany({
        data: Array.from({ length: 15 }, (_, index) => ({
          listingId: fullId,
          storagePath: `${fullId}/existing-${index}.webp`,
          displayOrder: index,
        })),
      });

      const res = await uploadPhoto(fullId, actors.owner.token, {
        buffer: pngPhoto,
        filename: 'one-too-many.png',
        contentType: 'image/png',
      });
      expect(res.status).toBe(422);
      expect(errorOf(res).code).toBe('BUSINESS_RULE_VIOLATION');
      expect(errorOf(res).details?.[0]).toMatchObject({ field: 'photos', code: 'PHOTO_LIMIT_REACHED' });
      expect(await prisma.listingPhoto.count({ where: { listingId: fullId } })).toBe(15);
    });
  });

  describe('moderation lifecycle', () => {
    it('requires at least one photo before submitting for review', async () => {
      const created = await post(
        `${API}/listings`,
        actors.owner.token,
        payload({ title: `Empty draft for submit ${suffix}` }),
      );
      expect(created.status).toBe(201);
      emptyDraftId = (created.body as Envelope<ListingDto>).data.id;

      const submit = await patch(`${API}/listings/${emptyDraftId}/status`, actors.owner.token, { action: 'submit' });
      expect(submit.status).toBe(422);
      expect(errorOf(submit).code).toBe('PHOTOS_REQUIRED');
      expect(errorOf(submit).details?.[0]).toMatchObject({ field: 'photos', code: 'required' });
    });

    it('submits, rejects invalid transitions and blocks non-admin approvals', async () => {
      const submit = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, { action: 'submit' });
      expect(submit.status).toBe(200);
      const submitted = (submit.body as Envelope<ListingDto>).data;
      expect(submitted.status).toBe('pending_review');
      expect(submitted.published_at).toBeNull();

      const duplicate = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, { action: 'submit' });
      expect(duplicate.status).toBe(400);
      expect(errorOf(duplicate).code).toBe('INVALID_STATE_TRANSITION');
      expect(errorOf(duplicate).details?.[0]).toMatchObject({ field: 'action', code: 'invalid_transition' });

      const ownerApprove = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, {
        action: 'approve',
      });
      expect(ownerApprove.status).toBe(403);
      expect(errorOf(ownerApprove).code).toBe('FORBIDDEN');

      const tenantApprove = await post(`${API}/admin/listings/${listingAId}/approve`, actors.tenant.token);
      expect(tenantApprove.status).toBe(403);

      const unknownApprove = await post(`${API}/admin/listings/${randomUUID()}/approve`, actors.admin.token);
      expect(unknownApprove.status).toBe(404);
    });

    it('shows pending listings in the admin queue and rejects them with a required reason', async () => {
      const queue = await get(
        `${API}/admin/listings?q=${encodeURIComponent(suffix)}&city=${encodeURIComponent('Bengaluru')}`,
        actors.admin.token,
      );
      expect(queue.status).toBe(200);
      const queueIds = idsOf(queue);
      expect(queueIds).toContain(listingAId);
      expect(queueIds).not.toContain(emptyDraftId);
      const queued = (queue.body as Envelope<ListingDto[]>).data.find((item) => item.id === listingAId);
      expect(queued?.requires_review).toBe(false);
      expect(queued?.address_line).toBeDefined();

      const nonAdminQueue = await get(`${API}/admin/listings`, actors.owner.token);
      expect(nonAdminQueue.status).toBe(403);

      const anonymousQueue = await get(`${API}/admin/listings`);
      expect(anonymousQueue.status).toBe(401);

      const missingReason = await post(`${API}/admin/listings/${listingAId}/reject`, actors.admin.token, {});
      expect(missingReason.status).toBe(400);
      expect(errorOf(missingReason).code).toBe('VALIDATION_ERROR');

      const shortReason = await post(`${API}/admin/listings/${listingAId}/reject`, actors.admin.token, {
        reason: 'no',
      });
      expect(shortReason.status).toBe(400);

      const rejected = await post(`${API}/admin/listings/${listingAId}/reject`, actors.admin.token, {
        reason: 'Photos do not show the kitchen or bathroom clearly',
      });
      expect(rejected.status).toBe(200);
      const body = (rejected.body as Envelope<ListingDto>).data;
      expect(body.status).toBe('rejected');
      expect(body.rejection_reason).toBe('Photos do not show the kitchen or bathroom clearly');
      expect(body.published_at).toBeNull();

      const hidden = await get(`${API}/listings/${listingAId}`, actors.tenant.token);
      expect(hidden.status).toBe(404);

      const ownerView = await get(`${API}/listings/${listingAId}`, actors.owner.token);
      expect((ownerView.body as Envelope<ListingDto>).data.rejection_reason).toBe(
        'Photos do not show the kitchen or bathroom clearly',
      );
    });

    it('resubmits, approves and exposes the public listing with rounded coordinates', async () => {
      const resubmit = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, { action: 'submit' });
      expect(resubmit.status).toBe(200);
      expect((resubmit.body as Envelope<ListingDto>).data.status).toBe('pending_review');
      expect((resubmit.body as Envelope<ListingDto>).data.rejection_reason).toBeNull();

      const approve = await post(`${API}/admin/listings/${listingAId}/approve`, actors.admin.token);
      expect(approve.status).toBe(200);
      const approved = (approve.body as Envelope<ListingDto>).data;
      expect(approved.status).toBe('active');
      expect(approved.published_at).not.toBeNull();
      expect(approved.rejection_reason).toBeNull();
      expect(approved.requires_review).toBe(false);

      const publicRes = await get(`${API}/listings/${listingAId}`, actors.tenant.token);
      expect(publicRes.status).toBe(200);
      const publicDto = (publicRes.body as Envelope<ListingDto>).data;
      expect(publicDto).not.toHaveProperty('address_line');
      expect(publicDto).not.toHaveProperty('latitude');
      expect(publicDto).not.toHaveProperty('longitude');
      expect(publicDto).not.toHaveProperty('rejection_reason');
      expect(publicDto).not.toHaveProperty('views_count');
      expect(publicDto.approx_latitude).toBe(12.972);
      expect(publicDto.approx_longitude).toBe(77.641);
      expect(publicDto.photos.map((photo) => photo.display_order)).toEqual([0, 1]);
      expect(publicDto.photos[0]?.url).toBe(photo1PublicUrl);
      expect(publicDto.units).toHaveLength(1);

      const ownerRes = await get(`${API}/listings/${listingAId}`, actors.owner.token);
      const ownerDto = (ownerRes.body as Envelope<ListingDto>).data;
      expect(ownerDto.address_line).toBe('Flat 4B, Secret Residency, 12th Main');
      expect(ownerDto.latitude).toBe(12.97164);
      expect(ownerDto.longitude).toBe(77.64124);
      expect(ownerDto.views_count).toBeGreaterThanOrEqual(1);

      const audit = await prisma.auditLog.findFirst({
        where: { resourceId: listingAId, action: 'listing.approved' },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit?.actorId).toBe(actors.admin.id);
    });

    it('increments the view counter for public detail reads', async () => {
      expect((await get(`${API}/listings/${listingAId}`)).status).toBe(200);
      expect((await get(`${API}/listings/${listingAId}`, actors.tenant2.token)).status).toBe(200);

      let views = 0;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const res = await get(`${API}/listings/${listingAId}`, actors.owner.token);
        views = (res.body as Envelope<ListingDto>).data.views_count ?? 0;
        if (views >= 3) {
          break;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      expect(views).toBeGreaterThanOrEqual(3);
    });

    it('allows non-commercial edits on an active listing without re-review', async () => {
      const updatedTitle = `Cozy single room near metro (updated) ${suffix}`;
      const res = await patch(`${API}/listings/${listingAId}`, actors.owner.token, {
        title: updatedTitle,
        house_rules: 'No smoking indoors. No overnight guests.',
      });
      expect(res.status).toBe(200);
      const body = (res.body as Envelope<ListingDto>).data;
      expect(body.title).toBe(updatedTitle);
      expect(body.status).toBe('active');
      expect(body.requires_review).toBe(false);
      expect(body.published_at).not.toBeNull();

      const publicRes = await get(`${API}/listings/${listingAId}`);
      expect(publicRes.status).toBe(200);
      expect((publicRes.body as Envelope<ListingDto>).data.title).toBe(updatedTitle);
    });

    it('sends an active listing back to review after a commercial edit, then re-approves it', async () => {
      const res = await patch(`${API}/listings/${listingAId}`, actors.owner.token, {
        monthly_rent_paise: 3_600_000,
      });
      expect(res.status).toBe(200);
      const pending = (res.body as Envelope<ListingDto>).data;
      expect(pending.status).toBe('pending_review');
      expect(pending.requires_review).toBe(true);
      expect(pending.published_at).toBeNull();
      expect(pending.monthly_rent_paise).toBe(3_600_000);

      const hidden = await get(`${API}/listings/${listingAId}`);
      expect(hidden.status).toBe(404);

      const queue = await get(`${API}/admin/listings?q=${encodeURIComponent(suffix)}`, actors.admin.token);
      const queued = (queue.body as Envelope<ListingDto[]>).data.find((item) => item.id === listingAId);
      expect(queued).toMatchObject({ status: 'pending_review', requires_review: true, monthly_rent_paise: 3_600_000 });

      const approve = await post(`${API}/admin/listings/${listingAId}/approve`, actors.admin.token);
      expect(approve.status).toBe(200);
      const active = (approve.body as Envelope<ListingDto>).data;
      expect(active.status).toBe('active');
      expect(active.requires_review).toBe(false);
      expect(active.published_at).not.toBeNull();

      const audit = await prisma.auditLog.findFirst({
        where: { resourceId: listingAId, action: 'listing.updated' },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit?.metadata).toMatchObject({ commercial_change: true, from_status: 'active', to_status: 'pending_review' });
    });

    it('pauses and resumes without re-review, then requires re-review when edited while paused', async () => {
      const paused = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, { action: 'pause' });
      expect(paused.status).toBe(200);
      expect((paused.body as Envelope<ListingDto>).data.status).toBe('paused');
      expect((await get(`${API}/listings/${listingAId}`)).status).toBe(404);
      expect((await get(`${API}/listings/${listingAId}/availability`)).status).toBe(404);

      const ownerAvailability = await get(`${API}/listings/${listingAId}/availability`, actors.owner.token);
      expect(ownerAvailability.status).toBe(200);
      const pausedAvailability = (ownerAvailability.body as Envelope<AvailabilityDto>).data;
      expect(pausedAvailability.status).toBe('paused');
      expect(pausedAvailability.units[0]).toMatchObject({ is_available: false, next_available_date: null });

      const pausedEdit = await patch(`${API}/listings/${listingAId}`, actors.owner.token, {
        security_deposit_paise: 7_200_000,
      });
      expect(pausedEdit.status).toBe(200);
      expect((pausedEdit.body as Envelope<ListingDto>).data).toMatchObject({
        status: 'paused',
        requires_review: true,
      });

      const resume = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, { action: 'resume' });
      expect(resume.status).toBe(200);
      expect((resume.body as Envelope<ListingDto>).data.status).toBe('pending_review');

      const approve = await post(`${API}/admin/listings/${listingAId}/approve`, actors.admin.token);
      expect(approve.status).toBe(200);
      expect((approve.body as Envelope<ListingDto>).data).toMatchObject({ status: 'active', requires_review: false });

      const pauseAgain = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, { action: 'pause' });
      expect((pauseAgain.body as Envelope<ListingDto>).data.status).toBe('paused');
      const resumeClean = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, { action: 'resume' });
      expect(resumeClean.status).toBe(200);
      expect((resumeClean.body as Envelope<ListingDto>).data).toMatchObject({
        status: 'active',
        requires_review: false,
      });
    });

    it('archives an active listing and makes it read-only and idempotently deletable', async () => {
      const archived = await patch(`${API}/listings/${listingAId}/status`, actors.owner.token, { action: 'archive' });
      expect(archived.status).toBe(200);
      expect((archived.body as Envelope<ListingDto>).data.status).toBe('archived');
      expect((await get(`${API}/listings/${listingAId}`)).status).toBe(404);

      const edit = await patch(`${API}/listings/${listingAId}`, actors.owner.token, { title: 'Should not be allowed' });
      expect(edit.status).toBe(400);
      expect(errorOf(edit).code).toBe('INVALID_STATE_TRANSITION');

      const upload = await uploadPhoto(listingAId, actors.owner.token, {
        buffer: pngPhoto,
        filename: 'late.png',
        contentType: 'image/png',
      });
      expect(upload.status).toBe(400);
      expect(errorOf(upload).code).toBe('INVALID_STATE_TRANSITION');

      const removePhoto = await del(`${API}/listings/${listingAId}/photos/${photo1Id}`, actors.owner.token);
      expect(removePhoto.status).toBe(400);

      const firstDelete = await del(`${API}/listings/${listingAId}`, actors.owner.token);
      expect(firstDelete.status).toBe(204);
      const secondDelete = await del(`${API}/listings/${listingAId}`, actors.owner.token);
      expect(secondDelete.status).toBe(204);

      const row = await prisma.listing.findUnique({ where: { id: listingAId } });
      expect(row?.status).toBe('archived');
    });

    it('rejects unknown status actions', async () => {
      const res = await patch(`${API}/listings/${listingBId}/status`, actors.owner.token, { action: 'explode' });
      expect(res.status).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
    });
  });

  describe('availability, delete rules and admin archive', () => {
    beforeAll(async () => {
      const active = await createDbListing({
        landlordId: actors.owner.id,
        title: `Availability fixture ${suffix}`,
        status: 'active',
        units: [
          { label: 'Room A', unitType: 'room', monthlyRentOverridePaise: 2_100_000n, occupancyLimit: 1 },
          { label: 'Room B', unitType: 'room', occupancyLimit: 2 },
          { label: 'Room C', unitType: 'room', occupancyLimit: 1 },
        ],
      });
      availabilityListingId = active.id;
      const unitA = active.units.find((unit) => unit.label === 'Room A');
      const unitB = active.units.find((unit) => unit.label === 'Room B');
      const unitC = active.units.find((unit) => unit.label === 'Room C');
      if (!unitA || !unitB || !unitC) {
        throw new Error('Availability fixture units missing');
      }
      lockedUnitId = unitA.id;
      freeUnitId = unitB.id;
      openEndedUnitId = unitC.id;

      await createTenancy({
        listingId: active.id,
        unitId: lockedUnitId,
        tenantId: actors.tenant.id,
        landlordId: actors.owner.id,
        tenancyStatus: 'pending_agreement',
        endDate: lockedEndDate,
      });
      await createTenancy({
        listingId: active.id,
        unitId: openEndedUnitId,
        tenantId: actors.tenant2.id,
        landlordId: actors.owner.id,
        tenancyStatus: 'active',
        endDate: null,
      });

      const suspended = await createDbListing({
        landlordId: actors.suspended.id,
        title: `Suspended landlord listing ${suffix}`,
        status: 'active',
        units: [{ label: 'Default', unitType: 'entire_place' }],
      });
      suspendedListingId = suspended.id;

      const activeNoHistory = await createDbListing({
        landlordId: actors.owner.id,
        title: `Active no history ${suffix}`,
        status: 'active',
      });
      activeNoHistoryId = activeNoHistory.id;

      const pendingApp = await createDbListing({
        landlordId: actors.owner.id,
        title: `Pending application listing ${suffix}`,
        status: 'active',
        units: [{ label: 'Default', unitType: 'entire_place' }],
      });
      pendingAppListingId = pendingApp.id;
      const pendingUnit = first(pendingApp.units);
      await prisma.rentalApplication.create({
        data: {
          listingId: pendingApp.id,
          unitId: pendingUnit.id,
          tenantId: actors.tenant.id,
          landlordId: actors.owner.id,
          proposedMoveInDate: today,
          proposedDurationMonths: 6,
          proposedRentPaise: 2_500_000n,
          applicationStatus: 'pending',
        },
      });

      const historyDraft = await createDbListing({
        landlordId: actors.owner.id,
        title: `Tenancy history draft ${suffix}`,
        status: 'draft',
        units: [{ label: 'Default', unitType: 'entire_place' }],
      });
      historyDraftId = historyDraft.id;
      await createTenancy({
        listingId: historyDraft.id,
        unitId: first(historyDraft.units).id,
        tenantId: actors.tenant.id,
        landlordId: actors.owner.id,
        tenancyStatus: 'completed',
        endDate: null,
      });

      const rented = await createDbListing({
        landlordId: actors.owner.id,
        title: `Rented listing ${suffix}`,
        status: 'rented',
      });
      rentedListingId = rented.id;

      const adminArchive = await createDbListing({
        landlordId: actors.owner.id,
        title: `AdminArchiveToken${suffix} policy target`,
        status: 'active',
      });
      adminArchiveId = adminArchive.id;
    });

    it('reports per-unit availability without leaking tenancy details', async () => {
      const res = await get(`${API}/listings/${availabilityListingId}/availability`, actors.tenant2.token);
      expect(res.status).toBe(200);
      const body = (res.body as Envelope<AvailabilityDto>).data;
      expect(body.listing_id).toBe(availabilityListingId);
      expect(body.status).toBe('active');
      expect(body.available_from).toBe('2026-01-01');
      expect(body).not.toHaveProperty('tenancies');
      expect(JSON.stringify(body)).not.toContain(actors.tenant.id);
      expect(JSON.stringify(body)).not.toContain('tenant_id');

      expect(body.units).toHaveLength(3);
      expect(body.units.map((unit) => unit.label)).toEqual(['Room A', 'Room B', 'Room C']);
      expect(body.units.find((unit) => unit.unit_id === lockedUnitId)).toMatchObject({
        is_available: false,
        next_available_date: expectedFreeDate,
        effective_rent_paise: 2_100_000,
      });
      expect(body.units.find((unit) => unit.unit_id === freeUnitId)).toMatchObject({
        is_available: true,
        next_available_date: null,
        effective_rent_paise: 2_500_000,
      });
      expect(body.units.find((unit) => unit.unit_id === openEndedUnitId)).toMatchObject({
        is_available: false,
        next_available_date: null,
      });

      const ownerRes = await get(`${API}/listings/${availabilityListingId}/availability`, actors.owner.token);
      expect(ownerRes.status).toBe(200);

      const unknown = await get(`${API}/listings/${randomUUID()}/availability`);
      expect(unknown.status).toBe(404);
      const draft = await get(`${API}/listings/${listingBId}/availability`);
      expect(draft.status).toBe(404);
    });

    it('hides and blocks listings and favorites tied to suspended landlords', async () => {
      expect((await get(`${API}/listings/${suspendedListingId}`)).status).toBe(404);
      expect((await get(`${API}/listings/${suspendedListingId}/availability`)).status).toBe(404);
      const favorite = await post(`${API}/favorites/${suspendedListingId}`, actors.tenant.token);
      expect(favorite.status).toBe(404);
      const availability = await get(`${API}/listings/${availabilityListingId}/availability`, actors.owner.token);
      expect(availability.status).toBe(200);
    });

    it('deletes a draft without history and removes its stored photo files', async () => {
      const ownDraft = await post(
        `${API}/listings`,
        actors.owner.token,
        payload({ title: `Draft to hard delete ${suffix}` }),
      );
      const draftId = (ownDraft.body as Envelope<ListingDto>).data.id;
      const uploaded = await uploadPhoto(draftId, actors.owner.token, {
        buffer: pngPhoto,
        filename: 'temp.png',
        contentType: 'image/png',
      });
      expect(uploaded.status).toBe(201);
      const photoRow = await prisma.listingPhoto.findFirstOrThrow({ where: { listingId: draftId } });

      const res = await del(`${API}/listings/${draftId}`, actors.owner.token);
      expect(res.status).toBe(204);
      await expect(prisma.listing.findUnique({ where: { id: draftId } })).resolves.toBeNull();
      await expect(prisma.listingPhoto.findMany({ where: { listingId: draftId } })).resolves.toHaveLength(0);
      await expect(storage.readObject(LISTING_PHOTO_BUCKET, photoRow.storagePath)).resolves.toBeNull();

      const audit = await prisma.auditLog.findFirst({
        where: { resourceId: draftId, action: 'listing.deleted' },
      });
      expect(audit?.metadata).toMatchObject({ hard_delete: true });
    });

    it('blocks deleting active, applied, tenanted and tenancy-history listings', async () => {
      const activeDelete = await del(`${API}/listings/${activeNoHistoryId}`, actors.owner.token);
      expect(activeDelete.status).toBe(409);
      expect(errorOf(activeDelete).code).toBe('CONFLICT');
      expect(errorOf(activeDelete).details?.[0]).toMatchObject({
        field: 'status',
        code: 'INVALID_STATE_TRANSITION',
      });

      const appliedDelete = await del(`${API}/listings/${pendingAppListingId}`, actors.owner.token);
      expect(appliedDelete.status).toBe(409);
      expect(errorOf(appliedDelete).details?.[0]).toMatchObject({ code: 'OPEN_APPLICATIONS' });

      const tenantedDelete = await del(`${API}/listings/${availabilityListingId}`, actors.owner.token);
      expect(tenantedDelete.status).toBe(409);
      expect(errorOf(tenantedDelete).details?.[0]).toMatchObject({ code: 'ACTIVE_TENANCY' });

      const archiveTenanted = await patch(`${API}/listings/${availabilityListingId}/status`, actors.owner.token, {
        action: 'archive',
      });
      expect(archiveTenanted.status).toBe(409);
      expect(errorOf(archiveTenanted).details?.[0]).toMatchObject({ code: 'ACTIVE_TENANCY' });

      const historyDelete = await del(`${API}/listings/${historyDraftId}`, actors.owner.token);
      expect(historyDelete.status).toBe(409);
      expect(errorOf(historyDelete).details?.[0]).toMatchObject({ code: 'TENANCY_HISTORY' });
    });

    it('archives a rented listing on delete and keeps the record', async () => {
      const res = await del(`${API}/listings/${rentedListingId}`, actors.owner.token);
      expect(res.status).toBe(204);
      const row = await prisma.listing.findUniqueOrThrow({ where: { id: rentedListingId } });
      expect(row.status).toBe('archived');
      expect((await del(`${API}/listings/${rentedListingId}`, actors.owner.token)).status).toBe(204);
    });

    it('lets admins archive any non-archived listing with a reason and audits it', async () => {
      const tooShort = await post(`${API}/admin/listings/${adminArchiveId}/archive`, actors.admin.token, {
        reason: 'no',
      });
      expect(tooShort.status).toBe(400);
      expect(errorOf(tooShort).code).toBe('VALIDATION_ERROR');

      const forbidden = await post(`${API}/admin/listings/${adminArchiveId}/archive`, actors.owner.token, {
        reason: 'Policy violation confirmed',
      });
      expect(forbidden.status).toBe(403);

      const res = await post(`${API}/admin/listings/${adminArchiveId}/archive`, actors.admin.token, {
        reason: 'Policy violation confirmed',
      });
      expect(res.status).toBe(200);
      expect((res.body as Envelope<ListingDto>).data.status).toBe('archived');

      const again = await post(`${API}/admin/listings/${adminArchiveId}/archive`, actors.admin.token, {
        reason: 'Policy violation confirmed',
      });
      expect(again.status).toBe(400);
      expect(errorOf(again).code).toBe('INVALID_STATE_TRANSITION');

      const audit = await prisma.auditLog.findFirst({
        where: { resourceId: adminArchiveId, action: 'listing.archived', actorId: actors.admin.id },
      });
      expect(audit?.metadata).toMatchObject({ by: 'admin', from_status: 'active', to_status: 'archived' });

      const list = await get(
        `${API}/admin/listings?status=archived&q=${encodeURIComponent(`AdminArchiveToken${suffix}`)}`,
        actors.admin.token,
      );
      expect(list.status).toBe(200);
      expect(idsOf(list)).toEqual([adminArchiveId]);
    });
  });

  describe('search', () => {
    beforeAll(async () => {
      const base = { city: searchCity, district: 'Jabalpur', state: 'Madhya Pradesh' };

      const s3 = await createDbListing({
        landlordId: actors.otherOwner.id,
        title: `Family 3BHK independent house ${suffix}`,
        status: 'active',
        ...base,
        locality: 'Vijay Nagar',
        postalCode: '482002',
        latitude: 24.6004,
        longitude: 80.6004,
        monthlyRentPaise: 5_000_000n,
        propertyType: 'entire_property',
        listingCategory: 'entire_property',
        furnishingStatus: 'unfurnished',
        bedrooms: 3,
        amenities: ['covered_parking'],
        tenantPreferences: { preferred_tenant_types: ['any'] },
        availableFrom: new Date('2026-03-01T00:00:00.000Z'),
        createdAt: new Date('2026-01-01T00:00:11.000Z'),
      });
      const s1 = await createDbListing({
        landlordId: actors.owner.id,
        title: `Prime 2BHK ${token}`,
        description: `Spacious flat with lift near Civil Lines. Ref ${token}.`,
        status: 'active',
        ...base,
        locality: 'Civil Lines',
        postalCode: '482001',
        latitude: 24.5004,
        longitude: 80.5004,
        monthlyRentPaise: 3_000_000n,
        propertyType: 'flat',
        listingCategory: 'private_unit',
        furnishingStatus: 'furnished',
        bedrooms: 2,
        amenities: ['wifi', 'lift'],
        tenantPreferences: { preferred_tenant_types: ['family'] },
        availableFrom: new Date('2026-01-10T00:00:00.000Z'),
        createdAt: new Date('2026-01-01T00:00:10.000Z'),
        units: [{ label: 'Default', unitType: 'entire_place' }],
        photoPaths: [],
      });
      await prisma.listingPhoto.create({
        data: { listingId: s1.id, storagePath: `${s1.id}/cover.webp`, displayOrder: 0 },
      });
      const s2 = await createDbListing({
        landlordId: actors.owner.id,
        title: `Budget PG ${token}`,
        description: `Furnished single room with meals and Wi-Fi. Ref ${token}.`,
        status: 'active',
        ...base,
        locality: 'Napier Town',
        postalCode: '482001',
        latitude: 24.5204,
        longitude: 80.5204,
        monthlyRentPaise: 1_200_000n,
        propertyType: 'pg',
        listingCategory: 'shared_space',
        furnishingStatus: 'furnished',
        bedrooms: 1,
        amenities: ['wifi', 'meals'],
        tenantPreferences: { preferred_tenant_types: ['student', 'working_professional'] },
        availableFrom: new Date('2026-02-01T00:00:00.000Z'),
        createdAt: new Date('2026-01-01T00:00:09.000Z'),
        units: [{ label: 'Default', unitType: 'room' }],
      });
      const s4 = await createDbListing({
        landlordId: actors.suspended.id,
        title: `Cheap room ${token}`,
        status: 'active',
        ...base,
        locality: 'Civil Lines',
        postalCode: '482001',
        latitude: 24.5004,
        longitude: 80.5004,
        monthlyRentPaise: 500_000n,
        propertyType: 'single_room',
        listingCategory: 'shared_space',
        tenantPreferences: { preferred_tenant_types: ['any'] },
      });
      const s5 = await createDbListing({
        landlordId: actors.owner.id,
        title: `Paused room ${token}`,
        status: 'paused',
        ...base,
        locality: 'Civil Lines',
        postalCode: '482001',
        latitude: 24.5004,
        longitude: 80.5004,
        monthlyRentPaise: 1_000_000n,
        propertyType: 'single_room',
        listingCategory: 'shared_space',
        tenantPreferences: { preferred_tenant_types: ['any'] },
      });
      const s6 = await createDbListing({
        landlordId: actors.owner.id,
        title: `Draft room ${token}`,
        status: 'draft',
        ...base,
        locality: 'Civil Lines',
        postalCode: '482001',
        latitude: 24.5004,
        longitude: 80.5004,
        monthlyRentPaise: 900_000n,
        propertyType: 'single_room',
        listingCategory: 'shared_space',
        tenantPreferences: { preferred_tenant_types: ['any'] },
      });
      searchListingIds = { s1: s1.id, s2: s2.id, s3: s3.id, s4: s4.id, s5: s5.id, s6: s6.id };
    });

    function searchQuery(extra: Record<string, string> = {}, withCity = true): string {
      const params = new URLSearchParams();
      if (withCity) {
        params.set('city', searchCity);
      }
      for (const [key, value] of Object.entries(extra)) {
        params.set(key, value);
      }
      return `${API}/search/listings?${params.toString()}`;
    }

    it('returns only active listings from active landlords, newest first, with privacy-safe DTOs', async () => {
      const res = await get(searchQuery());
      expect(res.status).toBe(200);
      const envelope = res.body as Envelope<ListingDto[]>;
      expect(envelope.meta).toMatchObject({ next_cursor: null, has_more: false });
      expect(envelope.data.map((item) => item.id)).toEqual([
        searchListingIds.s3,
        searchListingIds.s1,
        searchListingIds.s2,
      ]);

      for (const item of envelope.data) {
        expect(item).not.toHaveProperty('address_line');
        expect(item).not.toHaveProperty('latitude');
        expect(item).not.toHaveProperty('longitude');
        expect(item).not.toHaveProperty('views_count');
      }
      const s1 = envelope.data.find((item) => item.id === searchListingIds.s1);
      expect(s1?.approx_latitude).toBe(24.5);
      expect(s1?.approx_longitude).toBe(80.5);
      expect(s1?.photos[0]?.url).toContain(`/api/v1/files/public/listing-photos/${searchListingIds.s1}/cover.webp`);
      expect(s1?.photos[0]?.thumb_url).toContain('_thumb.webp');
      expect(s1?.units).toHaveLength(1);
      expect(s1?.landlord).toMatchObject({ id: actors.owner.id, full_name: 'Owner One' });
    });

    it('filters by full-text query with relevance ordering and cursor pagination', async () => {
      const res = await get(searchQuery({ q: token }));
      expect(res.status).toBe(200);
      const ids = idsOf(res);
      expect(ids).toHaveLength(2);
      expect(new Set(ids)).toEqual(new Set([searchListingIds.s1, searchListingIds.s2]));

      const page1 = await get(searchQuery({ q: token, limit: '1' }));
      expect(page1.status).toBe(200);
      const firstPage = page1.body as Envelope<ListingDto[]>;
      expect(firstPage.data).toHaveLength(1);
      expect(firstPage.meta?.next_cursor).toBeTruthy();

      const page2 = await get(
        searchQuery({ q: token, limit: '1', cursor: firstPage.meta?.next_cursor ?? '' }),
      );
      expect(page2.status).toBe(200);
      const secondPage = page2.body as Envelope<ListingDto[]>;
      expect(secondPage.data).toHaveLength(1);
      expect(secondPage.meta?.next_cursor).toBeNull();
      expect(first(firstPage.data).id).not.toBe(first(secondPage.data).id);

      const noMatch = await get(searchQuery({ q: `nomatch${suffix}` }));
      expect(idsOf(noMatch)).toEqual([]);
    });

    it('filters by property type, bedrooms and rent range (CSV and repeated params)', async () => {
      const byType = await get(searchQuery({ property_type: 'flat,pg' }));
      expect(new Set(idsOf(byType))).toEqual(new Set([searchListingIds.s1, searchListingIds.s2]));

      const repeated = await get(
        `${API}/search/listings?city=${encodeURIComponent(searchCity)}&property_type=flat&property_type=pg`,
      );
      expect(repeated.status).toBe(200);
      expect(new Set(idsOf(repeated))).toEqual(new Set([searchListingIds.s1, searchListingIds.s2]));

      const byBedrooms = await get(searchQuery({ bedrooms: '2,3' }));
      expect(idsOf(byBedrooms)).toEqual([searchListingIds.s3, searchListingIds.s1]);

      const byRent = await get(searchQuery({ min_rent_paise: '1200000', max_rent_paise: '3000000' }));
      expect(idsOf(byRent)).toEqual([searchListingIds.s1, searchListingIds.s2]);

      const byFurnishing = await get(searchQuery({ furnishing: 'furnished' }));
      expect(new Set(idsOf(byFurnishing))).toEqual(new Set([searchListingIds.s1, searchListingIds.s2]));

      const byAmenities = await get(searchQuery({ amenities: 'wifi,meals' }));
      expect(idsOf(byAmenities)).toEqual([searchListingIds.s2]);
    });

    it('filters by tenant type preferences including listings open to any tenant', async () => {
      const family = await get(searchQuery({ tenant_type: 'family' }));
      expect(new Set(idsOf(family))).toEqual(new Set([searchListingIds.s1, searchListingIds.s3]));

      const student = await get(searchQuery({ tenant_type: 'student' }));
      expect(new Set(idsOf(student))).toEqual(new Set([searchListingIds.s2, searchListingIds.s3]));

      const bachelor = await get(searchQuery({ tenant_type: 'bachelor' }));
      expect(idsOf(bachelor)).toEqual([searchListingIds.s3]);

      const professional = await get(searchQuery({ tenant_type: 'working_professional' }));
      expect(new Set(idsOf(professional))).toEqual(new Set([searchListingIds.s2, searchListingIds.s3]));
    });

    it('filters by postal code, locality substring and availability date', async () => {
      const byPostal = await get(searchQuery({ postal_code: '482001' }));
      expect(idsOf(byPostal)).toEqual([searchListingIds.s1, searchListingIds.s2]);

      const byLocality = await get(searchQuery({ locality: 'napier' }));
      expect(idsOf(byLocality)).toEqual([searchListingIds.s2]);

      const byCivil = await get(searchQuery({ locality: 'Civil' }));
      expect(idsOf(byCivil)).toEqual([searchListingIds.s1]);

      const availableNow = await get(searchQuery({ available_from: '2026-01-15' }));
      expect(idsOf(availableNow)).toEqual([searchListingIds.s1]);

      const availableLater = await get(searchQuery({ available_from: '2026-02-15' }));
      expect(idsOf(availableLater)).toEqual([searchListingIds.s1, searchListingIds.s2]);

      const tooEarly = await get(searchQuery({ available_from: '2026-01-01' }));
      expect(idsOf(tooEarly)).toEqual([]);
    });

    it('sorts by price ascending and descending with keyset cursors', async () => {
      const asc1 = await get(searchQuery({ sort: 'price_asc', limit: '2' }));
      const ascPage1 = asc1.body as Envelope<ListingDto[]>;
      expect(ascPage1.data.map((item) => item.id)).toEqual([searchListingIds.s2, searchListingIds.s1]);
      expect(ascPage1.meta?.next_cursor).toBeTruthy();

      const asc2 = await get(searchQuery({ sort: 'price_asc', limit: '2', cursor: ascPage1.meta?.next_cursor ?? '' }));
      const ascPage2 = asc2.body as Envelope<ListingDto[]>;
      expect(ascPage2.data.map((item) => item.id)).toEqual([searchListingIds.s3]);
      expect(ascPage2.meta?.next_cursor).toBeNull();

      const desc1 = await get(searchQuery({ sort: 'price_desc', limit: '2' }));
      const descPage1 = desc1.body as Envelope<ListingDto[]>;
      expect(descPage1.data.map((item) => item.id)).toEqual([searchListingIds.s3, searchListingIds.s1]);
      expect(descPage1.meta?.next_cursor).toBeTruthy();

      const desc2 = await get(
        searchQuery({ sort: 'price_desc', limit: '2', cursor: descPage1.meta?.next_cursor ?? '' }),
      );
      expect(idsOf(desc2)).toEqual([searchListingIds.s2]);

      const mismatched = await get(
        searchQuery({ sort: 'price_desc', limit: '2', cursor: descPage1.meta?.next_cursor ?? '' }),
      );
      expect(mismatched.status).toBe(200);
    });

    it('sorts by distance, applies radius filtering and paginates distance results', async () => {
      const base = { latitude: '24.5004', longitude: '80.5004' };

      const within50 = await get(searchQuery({ ...base, radius_km: '50', sort: 'distance' }));
      expect(within50.status).toBe(200);
      const items = (within50.body as Envelope<ListingDto[]>).data;
      expect(items.map((item) => item.id)).toEqual([
        searchListingIds.s1,
        searchListingIds.s2,
        searchListingIds.s3,
      ]);
      expect(first(items).distance_km).toBe(0);
      const second = items[1];
      const third = items[2];
      expect(second?.distance_km).toBeGreaterThan(1);
      expect(second?.distance_km).toBeLessThan(6);
      expect(third?.distance_km).toBeGreaterThan(10);
      expect(third?.distance_km).toBeLessThan(25);

      const within5 = await get(searchQuery({ ...base, radius_km: '5', sort: 'distance' }));
      expect(idsOf(within5)).toEqual([searchListingIds.s1, searchListingIds.s2]);

      const page1 = await get(searchQuery({ ...base, radius_km: '50', sort: 'distance', limit: '1' }));
      const page1Body = page1.body as Envelope<ListingDto[]>;
      expect(page1Body.data.map((item) => item.id)).toEqual([searchListingIds.s1]);
      const page2 = await get(
        searchQuery({
          ...base,
          radius_km: '50',
          sort: 'distance',
          limit: '1',
          cursor: page1Body.meta?.next_cursor ?? '',
        }),
      );
      const page2Body = page2.body as Envelope<ListingDto[]>;
      expect(page2Body.data.map((item) => item.id)).toEqual([searchListingIds.s2]);
      const page3 = await get(
        searchQuery({
          ...base,
          radius_km: '50',
          sort: 'distance',
          limit: '1',
          cursor: page2Body.meta?.next_cursor ?? '',
        }),
      );
      expect(idsOf(page3)).toEqual([searchListingIds.s3]);
    });

    it('rejects invalid search combinations and malformed or mismatched cursors', async () => {
      const latOnly = await get(searchQuery({ latitude: '24.5' }));
      expect(latOnly.status).toBe(400);
      expect(errorOf(latOnly).details?.[0]?.field).toBe('longitude');

      const noRadius = await get(searchQuery({ latitude: '24.5', longitude: '80.5' }));
      expect(noRadius.status).toBe(400);
      expect(errorOf(noRadius).details?.[0]?.field).toBe('radius_km');

      const invertedRent = await get(searchQuery({ min_rent_paise: '3000000', max_rent_paise: '1000000' }));
      expect(invertedRent.status).toBe(400);

      const relevanceNoQ = await get(searchQuery({ sort: 'relevance' }));
      expect(relevanceNoQ.status).toBe(400);
      expect(errorOf(relevanceNoQ).details?.[0]?.field).toBe('sort');

      const distanceNoCoords = await get(searchQuery({ sort: 'distance' }));
      expect(distanceNoCoords.status).toBe(400);

      const badSort = await get(searchQuery({ sort: 'random' }));
      expect(badSort.status).toBe(400);

      const badDate = await get(searchQuery({ available_from: '2026-02-31' }));
      expect(badDate.status).toBe(400);

      const badCursor = await get(searchQuery({ cursor: 'not-a-cursor' }));
      expect(badCursor.status).toBe(400);
      expect(errorOf(badCursor).details?.[0]).toMatchObject({ field: 'cursor', code: 'invalid_cursor' });

      const goodPage = await get(searchQuery({ sort: 'price_asc', limit: '1' }));
      const cursor = (goodPage.body as Envelope<ListingDto[]>).meta?.next_cursor ?? '';
      const wrongSort = await get(searchQuery({ sort: 'price_desc', limit: '1', cursor }));
      expect(wrongSort.status).toBe(400);
    });

    it('serves the same results through the GET /listings alias', async () => {
      const viaSearch = await get(searchQuery({ sort: 'price_asc', limit: '2' }));
      const viaAlias = await get(
        `${API}/listings?city=${encodeURIComponent(searchCity)}&sort=price_asc&limit=2`,
      );
      expect(viaAlias.status).toBe(200);
      expect(idsOf(viaAlias)).toEqual(idsOf(viaSearch));
      expect((viaAlias.body as Envelope<ListingDto[]>).meta?.next_cursor).toBe(
        (viaSearch.body as Envelope<ListingDto[]>).meta?.next_cursor,
      );
    });

    it('hydrates a search page with a bounded number of database queries', async () => {
      const queries: string[] = [];
      const listener = (event: { query: string }): void => {
        queries.push(event.query);
      };
      (prisma as unknown as { $on: (event: 'query', listener: (event: { query: string }) => void) => void }).$on(
        'query',
        listener,
      );
      const res = await get(searchQuery({ limit: '10' }));
      expect(res.status).toBe(200);
      expect(queries.length).toBeGreaterThanOrEqual(3);
      expect(queries.length).toBeLessThanOrEqual(8);
    });
  });

  describe('favorites', () => {
    it('saves listings idempotently and never exposes private location fields', async () => {
      const created = await post(`${API}/favorites/${searchListingIds.s1}`, actors.tenant.token);
      expect(created.status).toBe(201);
      const favorite = (created.body as Envelope<FavoriteDto>).data;
      expect(favorite.id).toBe(searchListingIds.s1);
      expect(favorite.is_available).toBe(true);
      expect(Number.isNaN(Date.parse(favorite.favorited_at))).toBe(false);
      expect(favorite).not.toHaveProperty('address_line');
      expect(favorite).not.toHaveProperty('latitude');
      expect(favorite).not.toHaveProperty('longitude');

      const duplicate = await post(`${API}/favorites/${searchListingIds.s1}`, actors.tenant.token);
      expect(duplicate.status).toBe(200);
      expect((duplicate.body as Envelope<FavoriteDto>).data.favorited_at).toBe(favorite.favorited_at);
      expect(
        await prisma.favorite.count({ where: { userId: actors.tenant.id, listingId: searchListingIds.s1 } }),
      ).toBe(1);
    });

    it('rejects favorites on invisible listings and unauthenticated access', async () => {
      const paused = await post(`${API}/favorites/${searchListingIds.s5}`, actors.tenant.token);
      expect(paused.status).toBe(404);

      const draft = await post(`${API}/favorites/${searchListingIds.s6}`, actors.tenant.token);
      expect(draft.status).toBe(404);

      const unknown = await post(`${API}/favorites/${randomUUID()}`, actors.tenant.token);
      expect(unknown.status).toBe(404);

      const invalid = await post(`${API}/favorites/not-a-uuid`, actors.tenant.token);
      expect(invalid.status).toBe(400);

      const anonymous = await get(`${API}/favorites`);
      expect(anonymous.status).toBe(401);
    });

    it('lets an owner save their own unpublished listing', async () => {
      const res = await post(`${API}/favorites/${emptyDraftId}`, actors.owner.token);
      expect(res.status).toBe(201);
      expect((res.body as Envelope<FavoriteDto>).data.is_available).toBe(false);

      const list = await get(`${API}/favorites`, actors.owner.token);
      expect(list.status).toBe(200);
      expect(idsOf(list)).toEqual([emptyDraftId]);
    });

    it('lists favorites newest first with availability flags and cursor pagination', async () => {
      expect((await post(`${API}/favorites/${searchListingIds.s2}`, actors.tenant.token)).status).toBe(201);
      expect((await post(`${API}/favorites/${searchListingIds.s3}`, actors.tenant.token)).status).toBe(201);

      const all = await get(`${API}/favorites`, actors.tenant.token);
      expect(all.status).toBe(200);
      const allEnvelope = all.body as Envelope<FavoriteDto[]>;
      expect(allEnvelope.data.map((item) => item.id)).toEqual([
        searchListingIds.s3,
        searchListingIds.s2,
        searchListingIds.s1,
      ]);
      expect(allEnvelope.data.every((item) => item.is_available)).toBe(true);

      await prisma.listing.update({ where: { id: searchListingIds.s2 }, data: { status: 'paused' } });
      const withPaused = await get(`${API}/favorites`, actors.tenant.token);
      const pausedItem = (withPaused.body as Envelope<FavoriteDto[]>).data.find(
        (item) => item.id === searchListingIds.s2,
      );
      expect(pausedItem?.is_available).toBe(false);
      await prisma.listing.update({ where: { id: searchListingIds.s2 }, data: { status: 'active' } });

      const page1 = await get(`${API}/favorites?limit=2`, actors.tenant.token);
      const page1Body = page1.body as Envelope<FavoriteDto[]>;
      expect(page1Body.data.map((item) => item.id)).toEqual([searchListingIds.s3, searchListingIds.s2]);
      expect(page1Body.meta?.next_cursor).toBeTruthy();

      const cursor = page1Body.meta?.next_cursor ?? '';
      const page2 = await get(`${API}/favorites?limit=2&cursor=${encodeURIComponent(cursor)}`, actors.tenant.token);
      const page2Body = page2.body as Envelope<FavoriteDto[]>;
      expect(page2Body.data.map((item) => item.id)).toEqual([searchListingIds.s1]);
      expect(page2Body.meta?.next_cursor).toBeNull();

      const foreignCursor = await get(`${API}/favorites?limit=2&cursor=${encodeURIComponent(cursor)}`, actors.tenant2.token);
      expect(foreignCursor.status).toBe(400);
      expect(errorOf(foreignCursor).details?.[0]).toMatchObject({ field: 'cursor', code: 'invalid_cursor' });
    });

    it('removes favorites idempotently', async () => {
      const removed = await del(`${API}/favorites/${searchListingIds.s2}`, actors.tenant.token);
      expect(removed.status).toBe(204);
      const removedAgain = await del(`${API}/favorites/${searchListingIds.s2}`, actors.tenant.token);
      expect(removedAgain.status).toBe(204);

      const unknown = await del(`${API}/favorites/${randomUUID()}`, actors.tenant.token);
      expect(unknown.status).toBe(204);

      const list = await get(`${API}/favorites`, actors.tenant.token);
      expect(idsOf(list)).toEqual([searchListingIds.s3, searchListingIds.s1]);
    });
  });

  describe('admin listing queue pagination', () => {
    it('paginates archived listings with a stable cursor', async () => {
      const page1 = await get(
        `${API}/admin/listings?status=archived&q=${encodeURIComponent(suffix)}&limit=2`,
        actors.admin.token,
      );
      expect(page1.status).toBe(200);
      const page1Body = page1.body as Envelope<ListingDto[]>;
      expect(page1Body.data).toHaveLength(2);
      expect(page1Body.meta?.next_cursor).toBeTruthy();

      const page2 = await get(
        `${API}/admin/listings?status=archived&q=${encodeURIComponent(suffix)}&limit=2&cursor=${encodeURIComponent(
          page1Body.meta?.next_cursor ?? '',
        )}`,
        actors.admin.token,
      );
      expect(page2.status).toBe(200);
      const page2Body = page2.body as Envelope<ListingDto[]>;
      expect(page2Body.data.length).toBeGreaterThanOrEqual(1);
      const seen = [...page1Body.data, ...page2Body.data].map((item) => item.id);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toContain(listingAId);
      expect(seen).toContain(adminArchiveId);

      const badCursor = await get(`${API}/admin/listings?cursor=garbage`, actors.admin.token);
      expect(badCursor.status).toBe(400);
    });
  });
});
