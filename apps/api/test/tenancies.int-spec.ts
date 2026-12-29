import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { type Server } from 'node:http';
import { join } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { ListingStatus, Prisma, UserRole } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { isTenancyConflictError } from '../src/applications/applications.service';
import { configureApp } from '../src/bootstrap';
import { AppConfigService } from '../src/common/config/app-config.service';
import { addDays, formatDateOnly, parseDateOnly } from '../src/common/date-only';
import { PrismaService } from '../src/prisma/prisma.service';
import { RealtimeService } from '../src/realtime/realtime.service';
import { StorageService } from '../src/storage';
import {
  AGREEMENT_DOCUMENT_BUCKET,
  MAX_AGREEMENT_BYTES,
} from '../src/tenancies/agreement-validation';
import { TenanciesService } from '../src/tenancies/tenancies.service';

jest.setTimeout(120000);

const API = '/api/v1';

interface Envelope<T> {
  data: T;
  meta?: { next_cursor: string | null; has_more: boolean; limit?: number; direction?: string };
}

interface ApiError {
  error: { code: string; message: string; details?: { field?: string; code?: string; issue?: string }[] };
}

interface UserCard {
  id: string;
  full_name: string;
  avatar_url: string | null;
  verification_status: string;
  member_since: string | null;
}

interface ListingSummary {
  id: string;
  title: string;
  property_type: string;
  city: string;
  locality: string;
  monthly_rent_paise: number;
  status: ListingStatus;
  cover_photo_url: string | null;
}

interface ExactAddress {
  address_line: string;
  locality: string;
  city: string;
  district: string;
  state: string;
  postal_code: string;
  latitude: number;
  longitude: number;
}

interface Contact {
  phone: string | null;
  email: string;
}

interface RentRecordSummary {
  total_count: number;
  total_amount_paise: number;
  by_status: { reported: number; acknowledged: number; disputed: number; cancelled: number };
}

interface TenancyListResponse {
  id: string;
  listing_id: string;
  listing: ListingSummary;
  unit_id: string;
  unit_label: string;
  tenant_id: string;
  landlord_id: string;
  application_id: string;
  start_date: string;
  end_date: string | null;
  monthly_rent_paise: number;
  security_deposit_paise: number;
  maintenance_charge_paise: number;
  maintenance_frequency: string;
  terms: Record<string, unknown> | null;
  agreement_status: string;
  tenancy_status: string;
  tenant_confirmed_at: string | null;
  landlord_confirmed_at: string | null;
  activated_at: string | null;
  terminated_at: string | null;
  termination_reason: string | null;
  created_at: string;
  updated_at: string;
}

interface TenancyDetailResponse extends TenancyListResponse {
  exact_address: ExactAddress;
  unit: { id: string; label: string; unit_type: string };
  tenant: UserCard;
  landlord: UserCard;
  counterpart: UserCard | null;
  tenant_contact: Contact;
  landlord_contact: Contact;
  counterpart_contact: Contact | null;
  agreement_document_url: string | null;
  rent_record_summary: RentRecordSummary;
}

interface ApplicationResponse {
  id: string;
  listing_id: string;
  tenant_id: string;
  landlord_id: string;
  application_status: string;
}

interface Actor {
  id: string;
  authUserId: string;
  email: string;
  token: string;
}

interface Actors {
  landlord: Actor;
  otherLandlord: Actor;
  tenantA: Actor;
  tenantB: Actor;
  tenantC: Actor;
  admin: Actor;
}

interface ListingFixtureOptions {
  landlordId: string;
  status?: ListingStatus;
  monthlyRentPaise?: bigint;
  securityDepositPaise?: bigint;
  maintenanceChargePaise?: bigint;
  maintenanceFrequency?: 'none' | 'monthly';
  units?: { label: string }[];
}

interface ListingFixture {
  id: string;
  unitIds: string[];
  units: { id: string; label: string }[];
}

interface UploadFile {
  buffer: Buffer;
  filename: string;
  contentType: string;
}

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

function errorOf(response: request.Response): ApiError['error'] {
  return (response.body as ApiError).error;
}

function dataOf<T>(response: request.Response): T {
  return (response.body as Envelope<T>).data;
}

function metaOf(response: request.Response): NonNullable<Envelope<unknown>['meta']> {
  const meta = (response.body as Envelope<unknown>).meta;
  if (!meta) {
    throw new Error('Expected response meta');
  }
  return meta;
}

function startOfToday(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function daysFromToday(days: number): Date {
  return addDays(startOfToday(), days);
}

function dateStr(days: number): string {
  return formatDateOnly(daysFromToday(days));
}

function dateValue(value: string): Date {
  const parsed = parseDateOnly(value);
  if (parsed === null) {
    throw new Error(`Invalid date-only value: ${value}`);
  }
  return parsed;
}

function plusDays(value: string, days: number): string {
  return formatDateOnly(addDays(dateValue(value), days));
}

function pathOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

function parseBinary(res: unknown, callback: (err: Error | null, body: Buffer) => void): void {
  const stream = res as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  stream.on('end', () => callback(null, Buffer.concat(chunks)));
  stream.on('error', (error: Error) => callback(error, Buffer.alloc(0)));
}

function payloadRecord(notification: { payload: Prisma.JsonValue | null } | undefined): Record<string, unknown> {
  const payload = notification?.payload;
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    return payload;
  }
  return {};
}

describe('Tenancies: lifecycle, agreement documents, expiry and admin oversight (integration)', () => {
  let app: INestApplication;
  let server: Server;
  let prisma: PrismaService;
  let config: AppConfigService;
  let storage: StorageService;
  let realtime: RealtimeService;
  let tenanciesService: TenanciesService;
  let actors: Actors;

  async function get(path: string, tokenValue?: string): Promise<request.Response> {
    const req = request(server).get(path);
    if (tokenValue !== undefined) {
      req.set('authorization', `Bearer ${tokenValue}`);
    }
    return req;
  }

  async function post(path: string, tokenValue: string, payload?: unknown): Promise<request.Response> {
    const req = request(server).post(path).set('authorization', `Bearer ${tokenValue}`);
    return payload === undefined ? req : req.send(payload as object);
  }

  async function patch(path: string, tokenValue: string, payload: unknown): Promise<request.Response> {
    return request(server).patch(path).set('authorization', `Bearer ${tokenValue}`).send(payload as object);
  }

  function requestConfirmTerms(
    tenancyId: string,
    tokenValue: string,
    file?: UploadFile,
  ): request.Test {
    let req = request(server)
      .post(`${API}/tenancies/${tenancyId}/confirm-terms`)
      .set('authorization', `Bearer ${tokenValue}`);
    if (file !== undefined) {
      req = req.attach('agreement', file.buffer, { filename: file.filename, contentType: file.contentType });
    }
    return req;
  }

  async function confirmTerms(
    tenancyId: string,
    tokenValue: string,
    file?: UploadFile,
  ): Promise<request.Response> {
    return requestConfirmTerms(tenancyId, tokenValue, file);
  }

  async function createActor(role: UserRole, fullName: string, phone?: string): Promise<Actor> {
    const user = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `tenancy-${role}-${randomUUID().slice(0, 8)}@rentok.local`,
        role,
        phone: phone ?? null,
        profile: { create: { fullName } },
      },
    });
    const jwt = new JwtService({ secret: config.supabaseJwtSecret });
    const signed = jwt.sign(
      { sub: user.authUserId, aud: config.supabaseJwtAudience, role: 'authenticated', email: user.email },
      { expiresIn: '1h' },
    );
    return { id: user.id, authUserId: user.authUserId, email: user.email, token: signed };
  }

  async function createListing(options: ListingFixtureOptions): Promise<ListingFixture> {
    const units = options.units ?? [{ label: 'Whole flat' }];
    const listing = await prisma.listing.create({
      data: {
        landlordId: options.landlordId,
        title: `Tenancy listing ${randomUUID().slice(0, 6)}`,
        description: 'Integration fixture listing for tenancy lifecycle tests.',
        propertyType: 'flat',
        listingCategory: 'private_unit',
        addressLine: 'Flat 9A, Hidden Residency, 7th Cross',
        locality: 'Indiranagar',
        landmark: 'Near Metro Station',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        postalCode: '560038',
        latitude: 12.9716,
        longitude: 77.6412,
        monthlyRentPaise: options.monthlyRentPaise ?? 2_500_000n,
        securityDepositPaise: options.securityDepositPaise ?? 5_000_000n,
        maintenanceChargePaise: options.maintenanceChargePaise ?? 0n,
        maintenanceFrequency: options.maintenanceFrequency ?? 'none',
        bedrooms: 2,
        bathrooms: 2,
        furnishingStatus: 'semi_furnished',
        amenities: ['lift'],
        houseRules: 'No smoking indoors.',
        availableFrom: daysFromToday(-30),
        minimumStayMonths: 6,
        occupancyLimit: 4,
        utilitiesIncluded: false,
        utilitiesNotes: 'Billed at actuals.',
        status: options.status ?? 'active',
        publishedAt: options.status === undefined || options.status === 'active' ? new Date() : null,
        requiresReview: false,
        units: {
          create: units.map((unit) => ({ label: unit.label, unitType: 'entire_place' })),
        },
      },
      include: { units: { orderBy: [{ label: 'asc' }, { id: 'asc' }] } },
    });
    return {
      id: listing.id,
      unitIds: listing.units.map((unit) => unit.id),
      units: listing.units.map((unit) => ({ id: unit.id, label: unit.label })),
    };
  }

  async function fetchDetail(tenancyId: string, tokenValue: string): Promise<TenancyDetailResponse> {
    const res = await get(`${API}/tenancies/${tenancyId}`, tokenValue);
    expect(res.status).toBe(200);
    return dataOf<TenancyDetailResponse>(res);
  }

  async function createAcceptedTenancy(options: {
    tenant: Actor;
    landlord?: Actor;
    listing?: ListingFixture;
    listingOptions?: Omit<ListingFixtureOptions, 'landlordId'>;
    unitId?: string;
    moveInDate?: string;
    durationMonths?: number;
    proposedRentPaise?: number;
  }): Promise<{ listing: ListingFixture; application: ApplicationResponse; tenancy: TenancyDetailResponse }> {
    const landlord = options.landlord ?? actors.landlord;
    const listing =
      options.listing ?? (await createListing({ landlordId: landlord.id, ...options.listingOptions }));
    const unitId = options.unitId ?? listing.unitIds[0] ?? '';
    const moveInDate = options.moveInDate ?? dateStr(30);
    const created = await post(`${API}/applications`, options.tenant.token, {
      listing_id: listing.id,
      unit_id: unitId,
      proposed_move_in_date: moveInDate,
      proposed_duration_months: options.durationMonths ?? 11,
      proposed_rent_paise: options.proposedRentPaise ?? 2_400_000,
    });
    expect(created.status).toBe(201);
    const application = dataOf<ApplicationResponse>(created);
    const accepted = await post(`${API}/applications/${application.id}/accept`, landlord.token);
    expect(accepted.status).toBe(200);
    const result = dataOf<{ application: ApplicationResponse; tenancy: { id: string } }>(accepted);
    const tenancy = await fetchDetail(result.tenancy.id, options.tenant.token);
    return { listing, application: result.application, tenancy };
  }

  async function activateTenancy(
    tenancyId: string,
    tenantToken: string,
    landlordToken: string,
  ): Promise<TenancyDetailResponse> {
    const first = await confirmTerms(tenancyId, tenantToken);
    expect(first.status).toBe(200);
    const second = await confirmTerms(tenancyId, landlordToken);
    expect(second.status).toBe(200);
    return dataOf<TenancyDetailResponse>(second);
  }

  async function listingStatus(listingId: string): Promise<ListingStatus> {
    const row = await prisma.listing.findUniqueOrThrow({ where: { id: listingId }, select: { status: true } });
    return row.status;
  }

  async function notificationsFor(
    userId: string,
    type?: string,
  ): Promise<{ id: string; type: string; title: string; body: string; payload: Prisma.JsonValue | null }[]> {
    return prisma.notification.findMany({
      where: { userId, ...(type !== undefined ? { type } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, type: true, title: true, body: true, payload: true },
    });
  }

  async function findAudit(action: string, resourceId: string) {
    return prisma.auditLog.findFirst({
      where: { action, resourceId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async function countAudits(action: string, resourceId: string): Promise<number> {
    return prisma.auditLog.count({ where: { action, resourceId } });
  }

  const pdfA = Buffer.from('%PDF-1.7\nTenancy agreement draft A\n');
  const pdfB = Buffer.from('%PDF-1.4\nTenancy agreement signed B\n');

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();

    server = httpServer(app);
    prisma = app.get(PrismaService);
    config = app.get(AppConfigService);
    storage = app.get(StorageService);
    realtime = app.get(RealtimeService);
    tenanciesService = app.get(TenanciesService);

    actors = {
      landlord: await createActor('landlord', 'Tenancy Landlord', '+919876543210'),
      otherLandlord: await createActor('landlord', 'Other Tenancy Landlord'),
      tenantA: await createActor('tenant', 'Tenancy Alpha', '+919811112222'),
      tenantB: await createActor('tenant', 'Tenancy Beta'),
      tenantC: await createActor('tenant', 'Tenancy Gamma'),
      admin: await createActor('admin', 'Tenancy Admin'),
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    if (!prisma || !actors) {
      return;
    }
    const userIds = [
      actors.landlord,
      actors.otherLandlord,
      actors.tenantA,
      actors.tenantB,
      actors.tenantC,
      actors.admin,
    ].map((actor) => actor.id);
    const listings = await prisma.listing.findMany({
      where: { landlordId: { in: userIds } },
      select: { id: true },
    });
    const listingIds = listings.map((row) => row.id);
    const tenancies = await prisma.tenancy.findMany({
      where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }] },
      select: { id: true },
    });
    const tenancyIds = tenancies.map((row) => row.id);
    const applications = await prisma.rentalApplication.findMany({
      where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }] },
      select: { id: true },
    });
    const applicationIds = applications.map((row) => row.id);
    const resourceIds = [...listingIds, ...tenancyIds, ...applicationIds];

    await prisma.rentRecord.deleteMany({ where: { tenancyId: { in: tenancyIds } } });
    await prisma.tenancy.deleteMany({ where: { id: { in: tenancyIds } } });
    await prisma.rentalApplication.deleteMany({ where: { id: { in: applicationIds } } });
    await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.notificationPreference.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.auditLog.deleteMany({
      where: { OR: [{ actorId: { in: userIds } }, { resourceId: { in: resourceIds } }] },
    });
    await prisma.listing.deleteMany({ where: { id: { in: listingIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });

    for (const tenancyId of tenancyIds) {
      await rm(join(config.storageLocalDir, AGREEMENT_DOCUMENT_BUCKET, tenancyId), {
        recursive: true,
        force: true,
      }).catch(() => undefined);
    }
    await app.close();
  });

  describe('list, detail privacy and admin oversight', () => {
    it('lists only the caller tenancies with filters and cursor pagination, and hides non-public fields on list items', async () => {
      const listingA = await createListing({ landlordId: actors.landlord.id });
      const listingB = await createListing({ landlordId: actors.landlord.id });
      const tenancyA = await createAcceptedTenancy({ tenant: actors.tenantA, listing: listingA });
      const tenancyB = await createAcceptedTenancy({ tenant: actors.tenantA, listing: listingB });

      const anonymous = await get(`${API}/tenancies`);
      expect(anonymous.status).toBe(401);

      const tenantList = await get(`${API}/tenancies?role=tenant`, actors.tenantA.token);
      expect(tenantList.status).toBe(200);
      const tenantItems = dataOf<TenancyListResponse[]>(tenantList);
      expect(tenantItems.map((item) => item.id)).toEqual(
        expect.arrayContaining([tenancyA.tenancy.id, tenancyB.tenancy.id]),
      );
      expect(tenantItems.every((item) => item.tenant_id === actors.tenantA.id)).toBe(true);
      expect(tenantItems.every((item) => item.listing.id !== undefined)).toBe(true);
      const firstItem = tenantItems[0];
      expect(firstItem).toBeDefined();
      expect((firstItem as unknown as Record<string, unknown>)['exact_address']).toBeUndefined();
      expect((firstItem as unknown as Record<string, unknown>)['counterpart']).toBeUndefined();
      expect((firstItem as unknown as Record<string, unknown>)['agreement_document_url']).toBeUndefined();

      const tenantAsLandlord = await get(`${API}/tenancies?role=landlord`, actors.tenantA.token);
      expect(dataOf<TenancyListResponse[]>(tenantAsLandlord)).toHaveLength(0);

      const landlordList = await get(`${API}/tenancies?role=landlord`, actors.landlord.token);
      const landlordIds = dataOf<TenancyListResponse[]>(landlordList).map((item) => item.id);
      expect(landlordIds).toEqual(expect.arrayContaining([tenancyA.tenancy.id, tenancyB.tenancy.id]));

      const otherLandlordList = await get(`${API}/tenancies`, actors.otherLandlord.token);
      expect(dataOf<TenancyListResponse[]>(otherLandlordList)).toHaveLength(0);
      const outsiderList = await get(`${API}/tenancies`, actors.tenantC.token);
      expect(dataOf<TenancyListResponse[]>(outsiderList)).toHaveLength(0);

      const statusFiltered = await get(`${API}/tenancies?status=active`, actors.tenantA.token);
      expect(dataOf<TenancyListResponse[]>(statusFiltered)).toHaveLength(0);
      const pendingFiltered = await get(`${API}/tenancies?status=pending_agreement`, actors.tenantA.token);
      const pendingIds = dataOf<TenancyListResponse[]>(pendingFiltered).map((item) => item.id);
      expect(pendingIds).toEqual(expect.arrayContaining([tenancyA.tenancy.id, tenancyB.tenancy.id]));

      const page1 = await get(`${API}/tenancies?role=tenant&limit=1`, actors.tenantA.token);
      expect(page1.status).toBe(200);
      const page1Items = dataOf<TenancyListResponse[]>(page1);
      expect(page1Items).toHaveLength(1);
      const cursor = metaOf(page1).next_cursor;
      expect(cursor).toBeTruthy();
      const page2 = await get(
        `${API}/tenancies?role=tenant&limit=1&cursor=${encodeURIComponent(cursor ?? '')}`,
        actors.tenantA.token,
      );
      expect(page2.status).toBe(200);
      expect(dataOf<TenancyListResponse[]>(page2)).toHaveLength(1);
      expect(dataOf<TenancyListResponse[]>(page2)[0]?.id).not.toBe(page1Items[0]?.id);

      const invalidCursor = await get(`${API}/tenancies?cursor=not-a-cursor`, actors.tenantA.token);
      expect(invalidCursor.status).toBe(400);
      const foreignCursor = await get(
        `${API}/tenancies?cursor=${encodeURIComponent(cursor ?? '')}`,
        actors.tenantC.token,
      );
      expect(foreignCursor.status).toBe(400);
      expect(errorOf(foreignCursor).code).toBe('VALIDATION_ERROR');
    });

    it('exposes exact address and contacts to participants and admins, and hides the tenancy from outsiders', async () => {
      const { tenancy } = await createAcceptedTenancy({ tenant: actors.tenantA });
      const tenantView = await fetchDetail(tenancy.id, actors.tenantA.token);
      expect(tenantView.exact_address).toMatchObject({
        address_line: 'Flat 9A, Hidden Residency, 7th Cross',
        city: 'Bengaluru',
        postal_code: '560038',
      });
      expect(tenantView.unit).toMatchObject({ id: tenancy.unit_id, label: 'Whole flat', unit_type: 'entire_place' });
      expect(tenantView.tenant).toMatchObject({ id: actors.tenantA.id, full_name: 'Tenancy Alpha' });
      expect(tenantView.landlord).toMatchObject({ id: actors.landlord.id, full_name: 'Tenancy Landlord' });
      expect(tenantView.counterpart).toMatchObject({ id: actors.landlord.id });
      expect(tenantView.counterpart_contact).toEqual({ phone: '+919876543210', email: actors.landlord.email });
      expect(tenantView.tenant_contact).toEqual({ phone: '+919811112222', email: actors.tenantA.email });
      expect(tenantView.landlord_contact).toEqual({ phone: '+919876543210', email: actors.landlord.email });
      expect(tenantView.agreement_document_url).toBeNull();
      expect(tenantView.rent_record_summary).toEqual({
        total_count: 0,
        total_amount_paise: 0,
        by_status: { reported: 0, acknowledged: 0, disputed: 0, cancelled: 0 },
      });

      const landlordView = await fetchDetail(tenancy.id, actors.landlord.token);
      expect(landlordView.counterpart).toMatchObject({ id: actors.tenantA.id });
      expect(landlordView.counterpart_contact).toEqual({ phone: '+919811112222', email: actors.tenantA.email });
      expect(landlordView.exact_address.address_line).toBe('Flat 9A, Hidden Residency, 7th Cross');

      const adminView = await fetchDetail(tenancy.id, actors.admin.token);
      expect(adminView.counterpart).toBeNull();
      expect(adminView.counterpart_contact).toBeNull();
      expect(adminView.tenant_contact).toEqual({ phone: '+919811112222', email: actors.tenantA.email });
      expect(adminView.landlord_contact).toEqual({ phone: '+919876543210', email: actors.landlord.email });
      expect(adminView.exact_address.postal_code).toBe('560038');

      const outsiderView = await get(`${API}/tenancies/${tenancy.id}`, actors.tenantC.token);
      expect(outsiderView.status).toBe(404);
      const otherLandlordView = await get(`${API}/tenancies/${tenancy.id}`, actors.otherLandlord.token);
      expect(otherLandlordView.status).toBe(404);
      const unknownView = await get(`${API}/tenancies/${randomUUID()}`, actors.tenantA.token);
      expect(unknownView.status).toBe(404);
      const malformedView = await get(`${API}/tenancies/not-a-uuid`, actors.tenantA.token);
      expect(malformedView.status).toBe(400);
    });
  });

  describe('dual confirmation and agreement documents', () => {
    it('requires both confirmations, validates the agreement PDF, activates the tenancy, rents the listing and publishes events', async () => {
      const { listing, tenancy } = await createAcceptedTenancy({ tenant: actors.tenantA });
      expect(tenancy.tenancy_status).toBe('pending_agreement');
      expect(await listingStatus(listing.id)).toBe('active');

      const tenantConfirm = await confirmTerms(tenancy.id, actors.tenantA.token);
      expect(tenantConfirm.status).toBe(200);
      const afterTenant = dataOf<TenancyDetailResponse>(tenantConfirm);
      expect(afterTenant.tenancy_status).toBe('pending_agreement');
      expect(afterTenant.tenant_confirmed_at).not.toBeNull();
      expect(afterTenant.landlord_confirmed_at).toBeNull();
      expect(afterTenant.activated_at).toBeNull();
      expect(afterTenant.agreement_status).toBe('not_uploaded');
      expect(afterTenant.agreement_document_url).toBeNull();
      expect(await listingStatus(listing.id)).toBe('active');

      const confirmAudit = await findAudit('tenancy.terms_confirmed', tenancy.id);
      expect(confirmAudit).toMatchObject({ actorId: actors.tenantA.id, resourceType: 'tenancy' });
      expect(confirmAudit?.metadata).toMatchObject({
        actor_role: 'tenant',
        tenant_confirmed: true,
        landlord_confirmed: false,
        agreement_uploaded: false,
      });
      const landlordConfirmNotifications = await notificationsFor(actors.landlord.id, 'tenancy_updated');
      const firstConfirmNotification = landlordConfirmNotifications.find(
        (row) => row.title === 'Tenancy terms confirmed' && payloadRecord(row).tenancy_id === tenancy.id,
      );
      expect(firstConfirmNotification).toBeDefined();
      expect(payloadRecord(firstConfirmNotification)).toMatchObject({
        tenancy_id: tenancy.id,
        status: 'pending_agreement',
        confirmed_by: 'tenant',
      });

      const outsiderConfirm = await confirmTerms(tenancy.id, actors.tenantC.token);
      expect(outsiderConfirm.status).toBe(404);
      const adminConfirm = await confirmTerms(tenancy.id, actors.admin.token);
      expect(adminConfirm.status).toBe(404);
      const outsiderPatch = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantC.token, {
        monthly_rent_paise: 1_000_000,
      });
      expect(outsiderPatch.status).toBe(404);

      const invalidType = await confirmTerms(tenancy.id, actors.landlord.token, {
        buffer: Buffer.from('not a pdf'),
        filename: 'notes.txt',
        contentType: 'text/plain',
      });
      expect(invalidType.status).toBe(415);
      expect(errorOf(invalidType).code).toBe('UNSUPPORTED_MEDIA_TYPE');

      const oversized = await confirmTerms(tenancy.id, actors.landlord.token, {
        buffer: Buffer.alloc(MAX_AGREEMENT_BYTES + 1),
        filename: 'huge.pdf',
        contentType: 'application/pdf',
      });
      expect(oversized.status).toBe(413);
      expect(errorOf(oversized).code).toBe('PAYLOAD_TOO_LARGE');

      const stillPending = await fetchDetail(tenancy.id, actors.tenantA.token);
      expect(stillPending.tenancy_status).toBe('pending_agreement');
      expect(stillPending.landlord_confirmed_at).toBeNull();

      const tenancySpy = jest.spyOn(realtime, 'tenancyUpdated');
      const notificationSpy = jest.spyOn(realtime, 'notificationNew');
      const landlordConfirm = await confirmTerms(tenancy.id, actors.landlord.token, {
        buffer: pdfA,
        filename: 'agreement.pdf',
        contentType: 'application/pdf',
      });
      expect(landlordConfirm.status).toBe(200);
      const activated = dataOf<TenancyDetailResponse>(landlordConfirm);
      expect(activated.tenancy_status).toBe('active');
      expect(activated.activated_at).not.toBeNull();
      expect(activated.tenant_confirmed_at).not.toBeNull();
      expect(activated.landlord_confirmed_at).not.toBeNull();
      expect(activated.agreement_status).toBe('signed');
      expect(activated.agreement_document_url).not.toBeNull();
      expect(await listingStatus(listing.id)).toBe('rented');

      expect(tenancySpy).toHaveBeenCalledTimes(1);
      expect(tenancySpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: tenancy.id, tenancy_status: 'active' }),
        [tenancy.tenant_id, tenancy.landlord_id],
      );
      expect(notificationSpy).toHaveBeenCalled();

      const tenantNotifications = await notificationsFor(actors.tenantA.id, 'tenancy_updated');
      const landlordNotifications = await notificationsFor(actors.landlord.id, 'tenancy_updated');
      for (const notifications of [tenantNotifications, landlordNotifications]) {
        const activationNotification = notifications.find(
          (row) => row.title === 'Tenancy activated' && payloadRecord(row).tenancy_id === tenancy.id,
        );
        expect(activationNotification).toBeDefined();
        expect(payloadRecord(activationNotification)).toMatchObject({
          tenancy_id: tenancy.id,
          status: 'active',
          agreement_status: 'signed',
        });
      }

      expect(await findAudit('tenancy.agreement_uploaded', tenancy.id)).toMatchObject({
        actorId: actors.landlord.id,
        resourceType: 'tenancy',
      });
      const activatedAudit = await findAudit('tenancy.activated', tenancy.id);
      expect(activatedAudit).toMatchObject({ actorId: actors.landlord.id, resourceType: 'tenancy' });
      expect(activatedAudit?.metadata).toMatchObject({
        status: 'active',
        listing_status_change: { from: 'active', to: 'rented' },
        agreement_status: 'signed',
      });

      const agreementUrl = activated.agreement_document_url ?? '';
      expect(agreementUrl).toContain(`/api/v1/files/signed/${AGREEMENT_DOCUMENT_BUCKET}/`);
      const served = await request(server).get(pathOf(agreementUrl)).buffer(true).parse(parseBinary);
      expect(served.status).toBe(200);
      expect(String(served.headers['content-type'])).toContain('application/pdf');
      expect(Buffer.isBuffer(served.body)).toBe(true);
      expect((served.body as Buffer).equals(pdfA)).toBe(true);

      const tamperedUrl = new URL(agreementUrl);
      tamperedUrl.searchParams.set('signature', 'tampered');
      const tampered = await request(server).get(`${tamperedUrl.pathname}${tamperedUrl.search}`);
      expect(tampered.status).toBe(403);
      expect(errorOf(tampered).code).toBe('FORBIDDEN');
      const expiredUrl = new URL(agreementUrl);
      expiredUrl.searchParams.set('expires', '1');
      const expired = await request(server).get(`${expiredUrl.pathname}${expiredUrl.search}`);
      expect(expired.status).toBe(403);

      const row = await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancy.id } });
      expect(row.agreementDocumentPath).toBeTruthy();
      const publicRoute = await request(server).get(
        `${API}/files/public/${AGREEMENT_DOCUMENT_BUCKET}/${row.agreementDocumentPath ?? ''}`,
      );
      expect(publicRoute.status).toBe(404);

      const confirmAgain = await confirmTerms(tenancy.id, actors.tenantA.token);
      expect(confirmAgain.status).toBe(400);
      expect(errorOf(confirmAgain).code).toBe('INVALID_STATE_TRANSITION');
      const activeTermsEdit = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        monthly_rent_paise: 2_600_000,
      });
      expect(activeTermsEdit.status).toBe(400);
      expect(errorOf(activeTermsEdit).code).toBe('INVALID_STATE_TRANSITION');
      expect(errorOf(activeTermsEdit).details?.[0]?.field).toBe('tenancy_status');
    });

    it('replaces the agreement document on re-upload, deletes the previous file and keeps not_uploaded when no document is provided', async () => {
      const { tenancy } = await createAcceptedTenancy({ tenant: actors.tenantA });
      const tenantUpload = await confirmTerms(tenancy.id, actors.tenantA.token, {
        buffer: pdfA,
        filename: 'tenant-draft.pdf',
        contentType: 'application/pdf',
      });
      expect(tenantUpload.status).toBe(200);
      const afterTenantUpload = dataOf<TenancyDetailResponse>(tenantUpload);
      expect(afterTenantUpload.tenancy_status).toBe('pending_agreement');
      expect(afterTenantUpload.agreement_status).toBe('uploaded');
      expect(afterTenantUpload.agreement_document_url).not.toBeNull();
      const firstPath = (await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancy.id } }))
        .agreementDocumentPath;
      expect(firstPath).toBeTruthy();
      expect((await storage.readObject(AGREEMENT_DOCUMENT_BUCKET, firstPath ?? ''))?.equals(pdfA)).toBe(true);

      const landlordUpload = await confirmTerms(tenancy.id, actors.landlord.token, {
        buffer: pdfB,
        filename: 'signed.pdf',
        contentType: 'application/pdf',
      });
      expect(landlordUpload.status).toBe(200);
      const activated = dataOf<TenancyDetailResponse>(landlordUpload);
      expect(activated.tenancy_status).toBe('active');
      expect(activated.agreement_status).toBe('signed');
      const secondPath = (await prisma.tenancy.findUniqueOrThrow({ where: { id: tenancy.id } }))
        .agreementDocumentPath;
      expect(secondPath).toBeTruthy();
      expect(secondPath).not.toBe(firstPath);
      expect(await storage.readObject(AGREEMENT_DOCUMENT_BUCKET, firstPath ?? '')).toBeNull();
      expect((await storage.readObject(AGREEMENT_DOCUMENT_BUCKET, secondPath ?? ''))?.equals(pdfB)).toBe(true);

      const url = activated.agreement_document_url ?? '';
      const served = await request(server).get(pathOf(url)).buffer(true).parse(parseBinary);
      expect(served.status).toBe(200);
      expect((served.body as Buffer).equals(pdfB)).toBe(true);

      const noDocument = await createAcceptedTenancy({ tenant: actors.tenantB });
      const activatedWithoutDocument = await activateTenancy(
        noDocument.tenancy.id,
        actors.tenantB.token,
        actors.landlord.token,
      );
      expect(activatedWithoutDocument.tenancy_status).toBe('active');
      expect(activatedWithoutDocument.agreement_status).toBe('not_uploaded');
      expect(activatedWithoutDocument.agreement_document_url).toBeNull();
      const noDocumentRow = await prisma.tenancy.findUniqueOrThrow({ where: { id: noDocument.tenancy.id } });
      expect(noDocumentRow.agreementDocumentPath).toBeNull();
    });
  });

  describe('PATCH pending tenancies', () => {
    it('ignores a no-op edit, resets confirmations on real changes and validates payloads', async () => {
      const { tenancy } = await createAcceptedTenancy({ tenant: actors.tenantA });
      const tenantConfirm = await confirmTerms(tenancy.id, actors.tenantA.token);
      expect(tenantConfirm.status).toBe(200);
      const confirmed = dataOf<TenancyDetailResponse>(tenantConfirm);
      const confirmedAt = confirmed.tenant_confirmed_at;
      expect(confirmedAt).not.toBeNull();

      const realtimeSpy = jest.spyOn(realtime, 'tenancyUpdated');
      const noOp = await patch(`${API}/tenancies/${tenancy.id}`, actors.landlord.token, {
        start_date: confirmed.start_date,
        end_date: confirmed.end_date,
        monthly_rent_paise: confirmed.monthly_rent_paise,
        security_deposit_paise: confirmed.security_deposit_paise,
        maintenance_charge_paise: confirmed.maintenance_charge_paise,
        maintenance_frequency: confirmed.maintenance_frequency,
        terms: confirmed.terms,
      });
      expect(noOp.status).toBe(200);
      const afterNoOp = dataOf<TenancyDetailResponse>(noOp);
      expect(afterNoOp.tenant_confirmed_at).toBe(confirmedAt);
      expect(afterNoOp.updated_at).toBe(confirmed.updated_at);
      expect(await countAudits('tenancy.updated', tenancy.id)).toBe(0);
      expect(realtimeSpy).not.toHaveBeenCalled();

      const changed = await patch(`${API}/tenancies/${tenancy.id}`, actors.landlord.token, {
        monthly_rent_paise: 2_650_000,
        maintenance_frequency: 'monthly',
        maintenance_charge_paise: 50_000,
        terms: { house_rules: 'Guests must leave by 10pm', notice_period_days: 30 },
      });
      expect(changed.status).toBe(200);
      const updated = dataOf<TenancyDetailResponse>(changed);
      expect(updated.monthly_rent_paise).toBe(2_650_000);
      expect(updated.maintenance_charge_paise).toBe(50_000);
      expect(updated.maintenance_frequency).toBe('monthly');
      expect(updated.terms).toEqual({ house_rules: 'Guests must leave by 10pm', notice_period_days: 30 });
      expect(updated.tenant_confirmed_at).toBeNull();
      expect(updated.landlord_confirmed_at).toBeNull();
      expect(updated.tenancy_status).toBe('pending_agreement');

      const updateAudit = await findAudit('tenancy.updated', tenancy.id);
      expect(updateAudit).toMatchObject({ actorId: actors.landlord.id, resourceType: 'tenancy' });
      expect(updateAudit?.metadata).toMatchObject({
        actor_role: 'landlord',
        changed_fields: ['monthly_rent_paise', 'maintenance_charge_paise', 'maintenance_frequency', 'terms'],
        confirmations_reset: true,
      });
      expect(realtimeSpy).toHaveBeenCalledTimes(1);
      expect(realtimeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: tenancy.id, monthly_rent_paise: 2_650_000 }),
        [tenancy.tenant_id, tenancy.landlord_id],
      );

      const tenantNotifications = await notificationsFor(actors.tenantA.id, 'tenancy_updated');
      const termsUpdatedNotification = tenantNotifications.find(
        (row) => row.title === 'Tenancy terms updated' && payloadRecord(row).tenancy_id === tenancy.id,
      );
      expect(termsUpdatedNotification).toBeDefined();
      expect(payloadRecord(termsUpdatedNotification)).toMatchObject({
        tenancy_id: tenancy.id,
        changed_fields: ['monthly_rent_paise', 'maintenance_charge_paise', 'maintenance_frequency', 'terms'],
        confirmations_reset: true,
      });

      const impossibleDate = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        start_date: '2026-02-31',
      });
      expect(impossibleDate.status).toBe(400);
      expect(errorOf(impossibleDate).details?.[0]?.field).toBe('start_date');

      const endNotAfterStart = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        start_date: dateStr(20),
        end_date: dateStr(20),
      });
      expect(endNotAfterStart.status).toBe(400);
      expect(errorOf(endNotAfterStart).details?.[0]?.field).toBe('end_date');

      const nullRent = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        monthly_rent_paise: null,
      });
      expect(nullRent.status).toBe(400);
      expect(errorOf(nullRent).code).toBe('VALIDATION_ERROR');

      const arrayTerms = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        terms: ['not', 'an', 'object'],
      });
      expect(arrayTerms.status).toBe(400);
      expect(errorOf(arrayTerms).code).toBe('VALIDATION_ERROR');

      const hugeTerms = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        terms: { blob: 'x'.repeat(11_000) },
      });
      expect(hugeTerms.status).toBe(400);
      expect(errorOf(hugeTerms).details?.[0]).toMatchObject({ field: 'terms', code: 'max_size' });

      const emptyBody = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {});
      expect(emptyBody.status).toBe(400);
      expect(errorOf(emptyBody).code).toBe('VALIDATION_ERROR');
      expect(errorOf(emptyBody).details?.[0]?.field).toBe('body');

      const adminPatch = await patch(`${API}/tenancies/${tenancy.id}`, actors.admin.token, {
        monthly_rent_paise: 2_600_000,
      });
      expect(adminPatch.status).toBe(404);

      const openEnded = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, { end_date: null });
      expect(openEnded.status).toBe(200);
      expect(dataOf<TenancyDetailResponse>(openEnded).end_date).toBeNull();
      expect(dataOf<TenancyDetailResponse>(openEnded).tenant_confirmed_at).toBeNull();
    });

    it('rejects date changes that overlap another unit tenancy and keeps the DB exclusion backstop', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const first = await createAcceptedTenancy({
        tenant: actors.tenantA,
        listing,
        moveInDate: dateStr(35),
        durationMonths: 1,
      });
      const secondStart = plusDays(first.tenancy.end_date ?? dateStr(60), 1);
      const second = await createAcceptedTenancy({
        tenant: actors.tenantB,
        listing,
        moveInDate: secondStart,
        durationMonths: 1,
      });
      expect(second.tenancy.start_date).toBe(secondStart);

      const overlapEnd = await patch(`${API}/tenancies/${first.tenancy.id}`, actors.landlord.token, {
        end_date: second.tenancy.start_date,
      });
      expect(overlapEnd.status).toBe(409);
      expect(errorOf(overlapEnd).code).toBe('TENANCY_CONFLICT');
      expect(errorOf(overlapEnd).details?.[0]?.field).toBe('start_date');
      const unchangedFirst = await fetchDetail(first.tenancy.id, actors.tenantA.token);
      expect(unchangedFirst.end_date).toBe(first.tenancy.end_date);

      const overlapStart = await patch(`${API}/tenancies/${second.tenancy.id}`, actors.landlord.token, {
        start_date: first.tenancy.start_date,
      });
      expect(overlapStart.status).toBe(409);
      expect(errorOf(overlapStart).code).toBe('TENANCY_CONFLICT');

      const openEndedSecond = await patch(`${API}/tenancies/${second.tenancy.id}`, actors.landlord.token, {
        end_date: null,
      });
      expect(openEndedSecond.status).toBe(200);
      expect(dataOf<TenancyDetailResponse>(openEndedSecond).end_date).toBeNull();

      let backstopError: unknown;
      try {
        await prisma.tenancy.update({
          where: { id: first.tenancy.id },
          data: { endDate: dateValue(plusDays(second.tenancy.start_date, 5)) },
        });
      } catch (error) {
        backstopError = error;
      }
      expect(backstopError).toBeDefined();
      expect(isTenancyConflictError(backstopError)).toBe(true);
    });
  });

  describe('active tenancy end-date extension', () => {
    it('allows only end-date extensions while active and rejects overlap with a later tenancy', async () => {
      const { listing, tenancy } = await createAcceptedTenancy({
        tenant: actors.tenantA,
        moveInDate: dateStr(0),
        durationMonths: 2,
      });
      const plannedEnd = tenancy.end_date ?? '';
      const newEnd = plusDays(plannedEnd, 10);
      const laterStart = plusDays(newEnd, 1);
      const later = await createAcceptedTenancy({
        tenant: actors.tenantB,
        listing,
        moveInDate: laterStart,
        durationMonths: 1,
      });
      const active = await activateTenancy(tenancy.id, actors.tenantA.token, actors.landlord.token);
      expect(active.tenancy_status).toBe('active');
      expect(active.end_date).toBe(tenancy.end_date);
      expect(await listingStatus(listing.id)).toBe('rented');

      const realtimeSpy = jest.spyOn(realtime, 'tenancyUpdated');
      const extended = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        end_date: newEnd,
      });
      expect(extended.status).toBe(200);
      const afterExtension = dataOf<TenancyDetailResponse>(extended);
      expect(afterExtension.end_date).toBe(newEnd);
      expect(afterExtension.tenancy_status).toBe('active');
      expect(afterExtension.tenant_confirmed_at).not.toBeNull();
      expect(afterExtension.landlord_confirmed_at).not.toBeNull();
      expect(realtimeSpy).toHaveBeenCalledTimes(1);
      expect(realtimeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: tenancy.id, end_date: newEnd }),
        [tenancy.tenant_id, tenancy.landlord_id],
      );

      const extensionAudit = await findAudit('tenancy.updated', tenancy.id);
      expect(extensionAudit?.metadata).toMatchObject({
        actor_role: 'tenant',
        changed_fields: ['end_date'],
        confirmations_reset: false,
        previous: { end_date: plannedEnd },
        new: { end_date: newEnd },
      });
      const landlordNotifications = await notificationsFor(actors.landlord.id, 'tenancy_updated');
      expect(
        landlordNotifications.some(
          (row) => row.title === 'Tenancy end date extended' && payloadRecord(row).tenancy_id === tenancy.id,
        ),
      ).toBe(true);

      const sameEnd = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, { end_date: newEnd });
      expect(sameEnd.status).toBe(400);
      expect(errorOf(sameEnd).details?.[0]?.field).toBe('end_date');
      const earlierEnd = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        end_date: plusDays(newEnd, -1),
      });
      expect(earlierEnd.status).toBe(400);
      expect(errorOf(earlierEnd).details?.[0]?.field).toBe('end_date');
      const removeEnd = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, { end_date: null });
      expect(removeEnd.status).toBe(400);
      expect(errorOf(removeEnd).details?.[0]?.field).toBe('end_date');

      for (const payload of [
        { monthly_rent_paise: 2_600_000 },
        { start_date: dateStr(0) },
        { terms: { notice_period_days: 15 } },
      ]) {
        const rejected = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, payload);
        expect(rejected.status).toBe(400);
        expect(errorOf(rejected).code).toBe('INVALID_STATE_TRANSITION');
        expect(errorOf(rejected).details?.[0]?.field).toBe('tenancy_status');
      }
      const empty = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {});
      expect(empty.status).toBe(400);
      expect(errorOf(empty).code).toBe('VALIDATION_ERROR');

      const outsider = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantC.token, { end_date: newEnd });
      expect(outsider.status).toBe(404);
      const admin = await patch(`${API}/tenancies/${tenancy.id}`, actors.admin.token, { end_date: newEnd });
      expect(admin.status).toBe(404);

      const overlap = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        end_date: later.tenancy.start_date,
      });
      expect(overlap.status).toBe(409);
      expect(errorOf(overlap).code).toBe('TENANCY_CONFLICT');
      expect(errorOf(overlap).details?.[0]?.field).toBe('end_date');
    });

    it('supports open-ended pending tenancies, clears confirmations on end_date removal and rejects extension once active', async () => {
      const { listing, tenancy } = await createAcceptedTenancy({ tenant: actors.tenantA });
      const tenantConfirm = await confirmTerms(tenancy.id, actors.tenantA.token);
      expect(tenantConfirm.status).toBe(200);
      const openEnded = await patch(`${API}/tenancies/${tenancy.id}`, actors.landlord.token, { end_date: null });
      expect(openEnded.status).toBe(200);
      const afterOpenEnded = dataOf<TenancyDetailResponse>(openEnded);
      expect(afterOpenEnded.end_date).toBeNull();
      expect(afterOpenEnded.tenant_confirmed_at).toBeNull();
      expect(afterOpenEnded.landlord_confirmed_at).toBeNull();

      const activated = await activateTenancy(tenancy.id, actors.tenantA.token, actors.landlord.token);
      expect(activated.tenancy_status).toBe('active');
      expect(activated.end_date).toBeNull();
      expect(await listingStatus(listing.id)).toBe('rented');

      const extendOpenEnded = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        end_date: dateStr(120),
      });
      expect(extendOpenEnded.status).toBe(422);
      expect(errorOf(extendOpenEnded).code).toBe('BUSINESS_RULE_VIOLATION');
      expect(errorOf(extendOpenEnded).details?.[0]).toMatchObject({ field: 'end_date', code: 'open_ended' });
    });
  });

  describe('termination', () => {
    it('cancels a pending tenancy, validates reasons and blocks further lifecycle actions', async () => {
      const { listing, tenancy } = await createAcceptedTenancy({ tenant: actors.tenantA });
      const outsiderTerminate = await post(`${API}/tenancies/${tenancy.id}/terminate`, actors.tenantC.token, {
        reason: 'Outsider reason',
      });
      expect(outsiderTerminate.status).toBe(404);
      const adminTerminate = await post(`${API}/tenancies/${tenancy.id}/terminate`, actors.admin.token, {
        reason: 'Admin reason',
      });
      expect(adminTerminate.status).toBe(404);

      const missingReason = await post(`${API}/tenancies/${tenancy.id}/terminate`, actors.tenantA.token);
      expect(missingReason.status).toBe(400);
      expect(errorOf(missingReason).code).toBe('VALIDATION_ERROR');
      const shortReason = await post(`${API}/tenancies/${tenancy.id}/terminate`, actors.tenantA.token, {
        reason: '  x  ',
      });
      expect(shortReason.status).toBe(400);
      expect(errorOf(shortReason).details?.[0]?.field).toBe('reason');
      const longReason = await post(`${API}/tenancies/${tenancy.id}/terminate`, actors.tenantA.token, {
        reason: 'x'.repeat(501),
      });
      expect(longReason.status).toBe(400);
      expect(errorOf(longReason).details?.[0]?.field).toBe('reason');

      const cancelled = await post(`${API}/tenancies/${tenancy.id}/terminate`, actors.tenantA.token, {
        reason: '  Changed mind  ',
      });
      expect(cancelled.status).toBe(200);
      const afterCancel = dataOf<TenancyDetailResponse>(cancelled);
      expect(afterCancel.tenancy_status).toBe('terminated');
      expect(afterCancel.terminated_at).not.toBeNull();
      expect(afterCancel.termination_reason).toBe('Changed mind');
      expect(await listingStatus(listing.id)).toBe('active');

      for (const notifications of [
        await notificationsFor(actors.tenantA.id, 'tenancy_updated'),
        await notificationsFor(actors.landlord.id, 'tenancy_updated'),
      ]) {
        expect(
          notifications.some(
            (row) => row.title === 'Tenancy cancelled' && payloadRecord(row).tenancy_id === tenancy.id,
          ),
        ).toBe(true);
      }
      const audit = await findAudit('tenancy.terminated', tenancy.id);
      expect(audit).toMatchObject({ actorId: actors.tenantA.id, resourceType: 'tenancy' });
      expect(audit?.metadata).toMatchObject({
        previous_status: 'pending_agreement',
        status: 'terminated',
        reason: 'Changed mind',
        listing_status_change: null,
      });

      const terminateAgain = await post(`${API}/tenancies/${tenancy.id}/terminate`, actors.tenantA.token, {
        reason: 'Second attempt',
      });
      expect(terminateAgain.status).toBe(400);
      expect(errorOf(terminateAgain).code).toBe('INVALID_STATE_TRANSITION');
      const complete = await post(`${API}/tenancies/${tenancy.id}/complete`, actors.tenantA.token);
      expect(complete.status).toBe(400);
      expect(errorOf(complete).code).toBe('INVALID_STATE_TRANSITION');
      const confirm = await confirmTerms(tenancy.id, actors.tenantA.token);
      expect(confirm.status).toBe(400);
      const edit = await patch(`${API}/tenancies/${tenancy.id}`, actors.tenantA.token, {
        monthly_rent_paise: 2_600_000,
      });
      expect(edit.status).toBe(400);
      expect(errorOf(edit).code).toBe('INVALID_STATE_TRANSITION');
    });

    it('terminates an active tenancy, releases rented listings and handles multi-unit availability', async () => {
      const single = await createAcceptedTenancy({
        tenant: actors.tenantA,
        moveInDate: dateStr(0),
        durationMonths: 2,
      });
      const active = await activateTenancy(single.tenancy.id, actors.tenantA.token, actors.landlord.token);
      expect(active.tenancy_status).toBe('active');
      expect(await listingStatus(single.listing.id)).toBe('rented');

      const terminated = await post(`${API}/tenancies/${single.tenancy.id}/terminate`, actors.landlord.token, {
        reason: 'Non-payment',
      });
      expect(terminated.status).toBe(200);
      const afterTerminate = dataOf<TenancyDetailResponse>(terminated);
      expect(afterTerminate.tenancy_status).toBe('terminated');
      expect(afterTerminate.termination_reason).toBe('Non-payment');
      expect(await listingStatus(single.listing.id)).toBe('active');

      for (const notifications of [
        await notificationsFor(actors.tenantA.id, 'tenancy_updated'),
        await notificationsFor(actors.landlord.id, 'tenancy_updated'),
      ]) {
        expect(
          notifications.some(
            (row) => row.title === 'Tenancy terminated' && payloadRecord(row).tenancy_id === single.tenancy.id,
          ),
        ).toBe(true);
      }
      const audit = await findAudit('tenancy.terminated', single.tenancy.id);
      expect(audit?.metadata).toMatchObject({
        previous_status: 'active',
        status: 'terminated',
        listing_status_change: { from: 'rented', to: 'active' },
      });

      const extendTerminated = await patch(`${API}/tenancies/${single.tenancy.id}`, actors.tenantA.token, {
        end_date: dateStr(200),
      });
      expect(extendTerminated.status).toBe(400);
      expect(errorOf(extendTerminated).code).toBe('INVALID_STATE_TRANSITION');
      const completeTerminated = await post(
        `${API}/tenancies/${single.tenancy.id}/complete`,
        actors.tenantA.token,
      );
      expect(completeTerminated.status).toBe(400);
      expect(errorOf(completeTerminated).code).toBe('INVALID_STATE_TRANSITION');

      const multi = await createListing({
        landlordId: actors.landlord.id,
        units: [{ label: 'Room A' }, { label: 'Room B' }],
      });
      const roomA = multi.units.find((unit) => unit.label === 'Room A');
      const roomB = multi.units.find((unit) => unit.label === 'Room B');
      expect(roomA && roomB).toBeTruthy();
      const tenancyA = await createAcceptedTenancy({
        tenant: actors.tenantA,
        listing: multi,
        unitId: roomA?.id ?? '',
        moveInDate: dateStr(0),
        durationMonths: 2,
      });
      await activateTenancy(tenancyA.tenancy.id, actors.tenantA.token, actors.landlord.token);
      expect(await listingStatus(multi.id)).toBe('active');

      const tenancyB = await createAcceptedTenancy({
        tenant: actors.tenantB,
        listing: multi,
        unitId: roomB?.id ?? '',
        moveInDate: dateStr(0),
        durationMonths: 2,
      });
      const activatedB = await activateTenancy(
        tenancyB.tenancy.id,
        actors.tenantB.token,
        actors.landlord.token,
      );
      expect(activatedB.tenancy_status).toBe('active');
      expect(await listingStatus(multi.id)).toBe('rented');

      const terminateA = await post(`${API}/tenancies/${tenancyA.tenancy.id}/terminate`, actors.tenantA.token, {
        reason: 'Relocating',
      });
      expect(terminateA.status).toBe(200);
      expect(await listingStatus(multi.id)).toBe('active');
      const auditA = await findAudit('tenancy.terminated', tenancyA.tenancy.id);
      expect(auditA?.metadata).toMatchObject({
        listing_status_change: { from: 'rented', to: 'active' },
      });
      const remainingB = await fetchDetail(tenancyB.tenancy.id, actors.tenantB.token);
      expect(remainingB.tenancy_status).toBe('active');
    });
  });

  describe('completion', () => {
    it('completes an active tenancy on the planned end date when past, releases the listing and rejects invalid transitions', async () => {
      const pending = await createAcceptedTenancy({ tenant: actors.tenantA });
      const completePending = await post(`${API}/tenancies/${pending.tenancy.id}/complete`, actors.tenantA.token);
      expect(completePending.status).toBe(400);
      expect(errorOf(completePending).code).toBe('INVALID_STATE_TRANSITION');

      const today = await createAcceptedTenancy({
        tenant: actors.tenantA,
        moveInDate: dateStr(0),
        durationMonths: 2,
      });
      const active = await activateTenancy(today.tenancy.id, actors.tenantA.token, actors.landlord.token);
      expect(await listingStatus(today.listing.id)).toBe('rented');
      const plannedEnd = active.end_date;
      expect(plannedEnd).not.toBeNull();

      const outsider = await post(`${API}/tenancies/${today.tenancy.id}/complete`, actors.tenantC.token);
      expect(outsider.status).toBe(404);
      const adminComplete = await post(`${API}/tenancies/${today.tenancy.id}/complete`, actors.admin.token);
      expect(adminComplete.status).toBe(404);

      const completed = await post(`${API}/tenancies/${today.tenancy.id}/complete`, actors.tenantA.token);
      expect(completed.status).toBe(200);
      const afterComplete = dataOf<TenancyDetailResponse>(completed);
      expect(afterComplete.tenancy_status).toBe('completed');
      expect(afterComplete.end_date).toBe(dateStr(0));
      expect(afterComplete.terminated_at).toBeNull();
      expect(await listingStatus(today.listing.id)).toBe('active');

      for (const notifications of [
        await notificationsFor(actors.tenantA.id, 'tenancy_updated'),
        await notificationsFor(actors.landlord.id, 'tenancy_updated'),
      ]) {
        expect(
          notifications.some(
            (row) => row.title === 'Tenancy completed' && payloadRecord(row).tenancy_id === today.tenancy.id,
          ),
        ).toBe(true);
      }
      const audit = await findAudit('tenancy.completed', today.tenancy.id);
      expect(audit).toMatchObject({ actorId: actors.tenantA.id, resourceType: 'tenancy' });
      expect(audit?.metadata).toMatchObject({
        previous_status: 'active',
        status: 'completed',
        previous_end_date: plannedEnd,
        end_date: dateStr(0),
        listing_status_change: { from: 'rented', to: 'active' },
      });

      const completeAgain = await post(`${API}/tenancies/${today.tenancy.id}/complete`, actors.tenantA.token);
      expect(completeAgain.status).toBe(400);
      expect(errorOf(completeAgain).code).toBe('INVALID_STATE_TRANSITION');
      const terminateCompleted = await post(`${API}/tenancies/${today.tenancy.id}/terminate`, actors.tenantA.token, {
        reason: 'Not possible',
      });
      expect(terminateCompleted.status).toBe(400);
      const patchCompleted = await patch(`${API}/tenancies/${today.tenancy.id}`, actors.tenantA.token, {
        end_date: dateStr(90),
      });
      expect(patchCompleted.status).toBe(400);
      expect(errorOf(patchCompleted).code).toBe('INVALID_STATE_TRANSITION');
      const confirmCompleted = await confirmTerms(today.tenancy.id, actors.tenantA.token);
      expect(confirmCompleted.status).toBe(400);
    });

    it('allows completing before the start date and keeps a planned end date that is already in the past', async () => {
      const future = await createAcceptedTenancy({
        tenant: actors.tenantA,
        moveInDate: dateStr(10),
        durationMonths: 2,
      });
      await activateTenancy(future.tenancy.id, actors.tenantA.token, actors.landlord.token);
      expect(await listingStatus(future.listing.id)).toBe('rented');
      const earlyComplete = await post(`${API}/tenancies/${future.tenancy.id}/complete`, actors.landlord.token);
      expect(earlyComplete.status).toBe(200);
      const early = dataOf<TenancyDetailResponse>(earlyComplete);
      expect(early.tenancy_status).toBe('completed');
      expect(early.end_date).toBe(dateStr(0));
      expect(early.end_date && early.start_date > early.end_date).toBe(true);
      expect(await listingStatus(future.listing.id)).toBe('active');

      const past = await createAcceptedTenancy({
        tenant: actors.tenantB,
        moveInDate: dateStr(0),
        durationMonths: 1,
      });
      await activateTenancy(past.tenancy.id, actors.tenantB.token, actors.landlord.token);
      expect(await listingStatus(past.listing.id)).toBe('rented');
      await prisma.tenancy.update({
        where: { id: past.tenancy.id },
        data: { startDate: dateValue(dateStr(-60)), endDate: dateValue(dateStr(-30)) },
      });
      const pastComplete = await post(`${API}/tenancies/${past.tenancy.id}/complete`, actors.tenantB.token);
      expect(pastComplete.status).toBe(200);
      const completed = dataOf<TenancyDetailResponse>(pastComplete);
      expect(completed.end_date).toBe(dateStr(-30));
      expect(await listingStatus(past.listing.id)).toBe('active');
      const audit = await findAudit('tenancy.completed', past.tenancy.id);
      expect(audit?.metadata).toMatchObject({
        previous_end_date: dateStr(-30),
        end_date: dateStr(-30),
        listing_status_change: { from: 'rented', to: 'active' },
      });
    });
  });

  describe('confirmation expiry job and concurrency', () => {
    it('expires only stale unconfirmed pending tenancies, releases listings, notifies parties and is idempotent', async () => {
      const now = new Date();
      const shared = await createListing({
        landlordId: actors.landlord.id,
        units: [{ label: 'Room A' }, { label: 'Room B' }],
      });
      const roomA = shared.units.find((unit) => unit.label === 'Room A');
      const roomB = shared.units.find((unit) => unit.label === 'Room B');

      const staleA = await createAcceptedTenancy({
        tenant: actors.tenantA,
        listing: shared,
        unitId: roomA?.id ?? '',
        moveInDate: dateStr(30),
      });
      const activeB = await createAcceptedTenancy({
        tenant: actors.tenantB,
        listing: shared,
        unitId: roomB?.id ?? '',
        moveInDate: dateStr(0),
        durationMonths: 2,
      });
      await activateTenancy(activeB.tenancy.id, actors.tenantB.token, actors.landlord.token);
      expect(await listingStatus(shared.id)).toBe('rented');

      const stalePartial = await createAcceptedTenancy({ tenant: actors.tenantA });
      const partialConfirm = await confirmTerms(stalePartial.tenancy.id, actors.tenantA.token);
      expect(partialConfirm.status).toBe(200);
      const fresh = await createAcceptedTenancy({ tenant: actors.tenantB });

      await prisma.tenancy.update({
        where: { id: staleA.tenancy.id },
        data: { createdAt: addDays(now, -8) },
      });
      await prisma.tenancy.update({
        where: { id: stalePartial.tenancy.id },
        data: { createdAt: addDays(now, -8) },
      });
      await prisma.tenancy.update({
        where: { id: fresh.tenancy.id },
        data: { createdAt: addDays(now, -6) },
      });
      await prisma.tenancy.update({
        where: { id: activeB.tenancy.id },
        data: { createdAt: addDays(now, -10) },
      });

      const tenancySpy = jest.spyOn(realtime, 'tenancyUpdated');
      const notificationSpy = jest.spyOn(realtime, 'notificationNew');
      const expired = await tenanciesService.expireUnconfirmedTenancies(now);
      expect(expired).toBe(2);
      expect(tenancySpy).toHaveBeenCalledTimes(2);
      expect(notificationSpy).toHaveBeenCalledTimes(4);

      const staleRow = await prisma.tenancy.findUniqueOrThrow({ where: { id: staleA.tenancy.id } });
      expect(staleRow.tenancyStatus).toBe('terminated');
      expect(staleRow.terminationReason).toBe('confirmation_expired');
      expect(staleRow.terminatedAt?.getTime()).toBe(now.getTime());
      const partialRow = await prisma.tenancy.findUniqueOrThrow({ where: { id: stalePartial.tenancy.id } });
      expect(partialRow.tenancyStatus).toBe('terminated');
      expect(partialRow.terminationReason).toBe('confirmation_expired');
      const freshRow = await prisma.tenancy.findUniqueOrThrow({ where: { id: fresh.tenancy.id } });
      expect(freshRow.tenancyStatus).toBe('pending_agreement');
      const activeRow = await prisma.tenancy.findUniqueOrThrow({ where: { id: activeB.tenancy.id } });
      expect(activeRow.tenancyStatus).toBe('active');

      expect(await listingStatus(shared.id)).toBe('active');
      const expiryAudit = await findAudit('tenancy.expired', staleA.tenancy.id);
      expect(expiryAudit).toMatchObject({ actorId: null, resourceType: 'tenancy' });
      expect(expiryAudit?.metadata).toMatchObject({
        listing_id: shared.id,
        previous_status: 'pending_agreement',
        status: 'terminated',
        reason: 'confirmation_expired',
        listing_status_change: { from: 'rented', to: 'active' },
      });
      expect(await findAudit('tenancy.expired', stalePartial.tenancy.id)).toMatchObject({ actorId: null });
      expect(await findAudit('tenancy.expired', fresh.tenancy.id)).toBeNull();

      for (const [recipientId, tenancyId] of [
        [actors.tenantA.id, staleA.tenancy.id],
        [actors.landlord.id, staleA.tenancy.id],
        [actors.tenantA.id, stalePartial.tenancy.id],
        [actors.landlord.id, stalePartial.tenancy.id],
      ] as const) {
        const notifications = await notificationsFor(recipientId, 'tenancy_updated');
        const expiredNotification = notifications.find(
          (row) => row.title === 'Tenancy confirmation expired' && payloadRecord(row).tenancy_id === tenancyId,
        );
        expect(expiredNotification).toBeDefined();
        expect(payloadRecord(expiredNotification)).toMatchObject({
          tenancy_id: tenancyId,
          status: 'terminated',
          reason: 'confirmation_expired',
        });
      }

      const secondRun = await tenanciesService.expireUnconfirmedTenancies(now);
      expect(secondRun).toBe(0);
      const freshAfter = await prisma.tenancy.findUniqueOrThrow({ where: { id: fresh.tenancy.id } });
      expect(freshAfter.tenancyStatus).toBe('pending_agreement');
    });

    it('serialises concurrent confirmations so activation and its notifications happen exactly once', async () => {
      const { listing, tenancy } = await createAcceptedTenancy({ tenant: actors.tenantA });
      const [tenantConfirm, landlordConfirm] = await Promise.all([
        confirmTerms(tenancy.id, actors.tenantA.token),
        confirmTerms(tenancy.id, actors.landlord.token),
      ]);
      expect(tenantConfirm.status).toBe(200);
      expect(landlordConfirm.status).toBe(200);

      const finalView = await fetchDetail(tenancy.id, actors.tenantA.token);
      expect(finalView.tenancy_status).toBe('active');
      expect(finalView.tenant_confirmed_at).not.toBeNull();
      expect(finalView.landlord_confirmed_at).not.toBeNull();
      expect(finalView.activated_at).not.toBeNull();
      expect(await listingStatus(listing.id)).toBe('rented');
      expect(await countAudits('tenancy.activated', tenancy.id)).toBe(1);
      expect(await countAudits('tenancy.terms_confirmed', tenancy.id)).toBe(2);

      for (const recipientId of [actors.tenantA.id, actors.landlord.id]) {
        const notifications = await notificationsFor(recipientId, 'tenancy_updated');
        const activatedNotifications = notifications.filter(
          (row) => row.title === 'Tenancy activated' && payloadRecord(row).tenancy_id === tenancy.id,
        );
        expect(activatedNotifications).toHaveLength(1);
      }
    });
  });

  describe('rent record summary and admin oversight', () => {
    it('summarises rent records on detail and exposes filtered admin tenancy oversight to admins only', async () => {
      const { tenancy } = await createAcceptedTenancy({
        tenant: actors.tenantA,
        moveInDate: dateStr(0),
        durationMonths: 2,
      });
      await activateTenancy(tenancy.id, actors.tenantA.token, actors.landlord.token);

      await prisma.rentRecord.createMany({
        data: [
          {
            tenancyId: tenancy.id,
            amountPaise: 1_000_000n,
            rentalPeriodStart: dateValue(dateStr(-30)),
            rentalPeriodEnd: dateValue(dateStr(-1)),
            paymentDate: dateValue(dateStr(-1)),
            paymentMethod: 'upi',
            reportedBy: actors.tenantA.id,
            acknowledgementStatus: 'reported',
          },
          {
            tenancyId: tenancy.id,
            amountPaise: 2_500_000n,
            rentalPeriodStart: dateValue(dateStr(-60)),
            rentalPeriodEnd: dateValue(dateStr(-31)),
            paymentDate: dateValue(dateStr(-31)),
            paymentMethod: 'bank_transfer',
            reportedBy: actors.tenantA.id,
            acknowledgementStatus: 'acknowledged',
          },
          {
            tenancyId: tenancy.id,
            amountPaise: 750_000n,
            rentalPeriodStart: dateValue(dateStr(-90)),
            rentalPeriodEnd: dateValue(dateStr(-61)),
            paymentDate: dateValue(dateStr(-61)),
            paymentMethod: 'cash',
            reportedBy: actors.tenantA.id,
            acknowledgementStatus: 'disputed',
          },
          {
            tenancyId: tenancy.id,
            amountPaise: 500_000n,
            rentalPeriodStart: dateValue(dateStr(-120)),
            rentalPeriodEnd: dateValue(dateStr(-91)),
            paymentDate: dateValue(dateStr(-91)),
            paymentMethod: 'other',
            reportedBy: actors.tenantA.id,
            acknowledgementStatus: 'cancelled',
          },
        ],
      });

      const detail = await fetchDetail(tenancy.id, actors.tenantA.token);
      expect(detail.rent_record_summary).toEqual({
        total_count: 4,
        total_amount_paise: 4_750_000,
        by_status: { reported: 1, acknowledged: 1, disputed: 1, cancelled: 1 },
      });
      const listItem = dataOf<TenancyListResponse[]>(
        await get(`${API}/tenancies?role=tenant&status=active&limit=50`, actors.tenantA.token),
      ).find((item) => item.id === tenancy.id);
      expect(listItem).toBeDefined();
      expect((listItem as unknown as Record<string, unknown>)['rent_record_summary']).toBeUndefined();

      const anonymousAdmin = await get(`${API}/admin/tenancies`);
      expect(anonymousAdmin.status).toBe(401);
      const tenantAdminList = await get(`${API}/admin/tenancies`, actors.tenantA.token);
      expect(tenantAdminList.status).toBe(403);
      expect(errorOf(tenantAdminList).code).toBe('FORBIDDEN');
      const landlordAdminList = await get(`${API}/admin/tenancies`, actors.landlord.token);
      expect(landlordAdminList.status).toBe(403);

      const adminList = await get(`${API}/admin/tenancies?status=active&limit=50`, actors.admin.token);
      expect(adminList.status).toBe(200);
      const adminItems = dataOf<TenancyListResponse[]>(adminList);
      expect(adminItems.some((item) => item.id === tenancy.id)).toBe(true);
      expect(adminItems.every((item) => item.tenancy_status === 'active')).toBe(true);
      const adminFirst = adminItems[0];
      expect(adminFirst).toBeDefined();
      expect((adminFirst as unknown as Record<string, unknown>)['exact_address']).toBeUndefined();
      expect((adminFirst as unknown as Record<string, unknown>)['tenant_contact']).toBeUndefined();

      const adminCompleted = await get(`${API}/admin/tenancies?status=completed&limit=50`, actors.admin.token);
      expect(adminCompleted.status).toBe(200);
      expect(dataOf<TenancyListResponse[]>(adminCompleted).some((item) => item.id === tenancy.id)).toBe(false);

      const adminPage1 = await get(`${API}/admin/tenancies?limit=1`, actors.admin.token);
      expect(adminPage1.status).toBe(200);
      expect(dataOf<TenancyListResponse[]>(adminPage1)).toHaveLength(1);
      const adminCursor = metaOf(adminPage1).next_cursor;
      expect(adminCursor).toBeTruthy();
      const adminPage2 = await get(
        `${API}/admin/tenancies?limit=1&cursor=${encodeURIComponent(adminCursor ?? '')}`,
        actors.admin.token,
      );
      expect(adminPage2.status).toBe(200);
      const page2Items = dataOf<TenancyListResponse[]>(adminPage2);
      expect(page2Items).toHaveLength(1);
      expect(page2Items[0]?.id).not.toBe(dataOf<TenancyListResponse[]>(adminPage1)[0]?.id);
      const adminBadStatus = await get(`${API}/admin/tenancies?status=unknown`, actors.admin.token);
      expect(adminBadStatus.status).toBe(400);
    });
  });
});
