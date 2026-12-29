import { randomUUID } from 'node:crypto';
import { type Server } from 'node:http';
import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type {
  ApplicationStatus,
  ListingStatus,
  Prisma,
  UserRole,
  VisitStatus,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { isTenancyConflictError } from '../src/applications/applications.service';
import { configureApp } from '../src/bootstrap';
import { AppConfigService } from '../src/common/config/app-config.service';
import { addDays, formatDateOnly, leaseEndDate, parseDateOnly } from '../src/common/date-only';
import { ApplicationsExpiryService } from '../src/jobs/applications-expiry.service';
import { PrismaService } from '../src/prisma/prisma.service';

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

interface VisitResponse {
  id: string;
  listing_id: string;
  listing: ListingSummary;
  unit_id: string | null;
  unit_label: string | null;
  tenant_id: string;
  landlord_id: string;
  requested_date: string;
  requested_time_slot: string;
  proposed_date: string | null;
  proposed_time_slot: string | null;
  status: VisitStatus;
  notes: string | null;
  response_note: string | null;
  cancellation_reason: string | null;
  created_at: string;
  updated_at: string;
  tenant?: UserCard;
  landlord?: UserCard;
  counterpart?: UserCard;
}

interface ApplicationResponse {
  id: string;
  listing_id: string;
  listing: ListingSummary;
  unit_id: string | null;
  unit_label: string | null;
  tenant_id: string;
  landlord_id: string;
  proposed_move_in_date: string;
  proposed_duration_months: number;
  proposed_rent_paise: number;
  tenant_message: string | null;
  application_status: ApplicationStatus;
  decision_note: string | null;
  decided_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  tenant?: UserCard;
  landlord?: UserCard;
  counterpart?: UserCard;
  exact_address?: ExactAddress | null;
}

interface TenancyResponse {
  id: string;
  listing_id: string;
  unit_id: string;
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
  tenancy_status: string;
  created_at: string;
  updated_at: string;
}

interface MessageResponse {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  attachment_path: string | null;
  read_at: string | null;
  created_at: string;
  is_read: boolean;
}

interface ConversationResponse {
  id: string;
  listing_id: string;
  listing: ListingSummary;
  tenant_id: string;
  landlord_id: string;
  counterpart: UserCard;
  last_message: { id: string; body: string; sender_id: string; created_at: string; has_attachment: boolean } | null;
  unread_count: number;
  last_message_at: string | null;
  created_at: string;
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
}

interface ListingFixtureOptions {
  landlordId: string;
  status?: ListingStatus;
  monthlyRentPaise?: bigint;
  securityDepositPaise?: bigint;
  maintenanceChargePaise?: bigint;
  maintenanceFrequency?: 'none' | 'monthly';
  availableFrom?: Date;
  units?: { label: string; monthlyRentOverridePaise?: bigint | null; isActive?: boolean }[];
}

interface ListingFixture {
  id: string;
  unitIds: string[];
  units: { id: string; label: string }[];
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

function firstDayOfNextMonth(): Date {
  const today = startOfToday();
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
}

function isoInstant(value: string): number {
  return new Date(value).getTime();
}

function payloadRecord(notification: { payload: Prisma.JsonValue | null } | undefined): Record<string, unknown> {
  const payload = notification?.payload;
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    return payload;
  }
  return {};
}

describe('Interactions: visits, applications, conversations, notifications and expiry (integration)', () => {
  let app: INestApplication;
  let server: Server;
  let prisma: PrismaService;
  let config: AppConfigService;
  let expiryService: ApplicationsExpiryService;
  let actors: Actors;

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

  async function createActor(role: UserRole, fullName: string): Promise<Actor> {
    const user = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `int-${role}-${randomUUID().slice(0, 8)}@rentok.local`,
        role,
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
        title: `Interaction listing ${randomUUID().slice(0, 6)}`,
        description: 'Integration fixture listing for visits, applications and conversations.',
        propertyType: 'flat',
        listingCategory: 'private_unit',
        addressLine: 'Flat 4B, Secret Residency, 12th Main',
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
        availableFrom: options.availableFrom ?? daysFromToday(-30),
        minimumStayMonths: 6,
        occupancyLimit: 4,
        utilitiesIncluded: false,
        utilitiesNotes: 'Billed at actuals.',
        status: options.status ?? 'active',
        publishedAt: options.status === undefined || options.status === 'active' ? new Date() : null,
        requiresReview: false,
        units: {
          create: units.map((unit) => ({
            label: unit.label,
            unitType: 'entire_place',
            monthlyRentOverridePaise: unit.monthlyRentOverridePaise ?? null,
            isActive: unit.isActive ?? true,
          })),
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

  function visitBody(listingId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      listing_id: listingId,
      requested_date: dateStr(3),
      requested_time_slot: 'morning_0900_1200',
      ...overrides,
    };
  }

  function applicationBody(listingId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      listing_id: listingId,
      proposed_move_in_date: firstDayOfNextMonthDate(),
      proposed_duration_months: 11,
      proposed_rent_paise: 2_400_000,
      ...overrides,
    };
  }

  function firstDayOfNextMonthDate(): string {
    return formatDateOnly(firstDayOfNextMonth());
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

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();

    server = httpServer(app);
    prisma = app.get(PrismaService);
    config = app.get(AppConfigService);
    expiryService = app.get(ApplicationsExpiryService);

    actors = {
      landlord: await createActor('landlord', 'Interaction Landlord'),
      otherLandlord: await createActor('landlord', 'Other Landlord'),
      tenantA: await createActor('tenant', 'Tenant Alpha'),
      tenantB: await createActor('tenant', 'Tenant Beta'),
      tenantC: await createActor('tenant', 'Tenant Gamma'),
    };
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
    ].map((actor) => actor.id);
    const listings = await prisma.listing.findMany({
      where: { landlordId: { in: userIds } },
      select: { id: true },
    });
    const listingIds = listings.map((listing) => listing.id);
    const entityIds = async (): Promise<string[]> => {
      const [applications, visits, conversations, tenancies] = await Promise.all([
        prisma.rentalApplication.findMany({
          where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }] },
          select: { id: true },
        }),
        prisma.propertyVisit.findMany({
          where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }] },
          select: { id: true },
        }),
        prisma.conversation.findMany({
          where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }] },
          select: { id: true },
        }),
        prisma.tenancy.findMany({
          where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }] },
          select: { id: true },
        }),
      ]);
      return [
        ...listingIds,
        ...applications.map((row) => row.id),
        ...visits.map((row) => row.id),
        ...conversations.map((row) => row.id),
        ...tenancies.map((row) => row.id),
      ];
    };
    const resourceIds = await entityIds();
    await prisma.tenancy.deleteMany({
      where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }, { listingId: { in: listingIds } }] },
    });
    await prisma.rentalApplication.deleteMany({
      where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }, { listingId: { in: listingIds } }] },
    });
    await prisma.propertyVisit.deleteMany({
      where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }, { listingId: { in: listingIds } }] },
    });
    await prisma.message.deleteMany({
      where: { OR: [{ senderId: { in: userIds } }] },
    });
    await prisma.conversation.deleteMany({
      where: { OR: [{ tenantId: { in: userIds } }, { landlordId: { in: userIds } }] },
    });
    await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.notificationPreference.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.auditLog.deleteMany({
      where: { OR: [{ actorId: { in: userIds } }, { resourceId: { in: resourceIds } }] },
    });
    await prisma.listing.deleteMany({ where: { id: { in: listingIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  describe('visits', () => {
    it('creates a requested visit, resolves the single unit, notifies the landlord and writes an audit log', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const res = await post(`${API}/visits`, actors.tenantA.token, visitBody(listing.id, { notes: '  Prefer morning  ' }));
      expect(res.status).toBe(201);
      const visit = dataOf<VisitResponse>(res);
      expect(visit.status).toBe('requested');
      expect(visit.listing_id).toBe(listing.id);
      expect(visit.listing.id).toBe(listing.id);
      expect(visit.unit_id).toBe(listing.unitIds[0]);
      expect(visit.unit_label).toBe('Whole flat');
      expect(visit.tenant_id).toBe(actors.tenantA.id);
      expect(visit.landlord_id).toBe(actors.landlord.id);
      expect(visit.notes).toBe('Prefer morning');
      expect(visit.response_note).toBeNull();
      expect(visit.cancellation_reason).toBeNull();
      expect(visit.counterpart?.id).toBe(actors.landlord.id);
      expect(visit.tenant?.id).toBe(actors.tenantA.id);
      expect(visit.landlord?.id).toBe(actors.landlord.id);

      const row = await prisma.propertyVisit.findUnique({ where: { id: visit.id } });
      expect(row?.status).toBe('requested');
      expect(formatDateOnly(row?.requestedDate ?? new Date(0))).toBe(dateStr(3));

      const notifications = await notificationsFor(actors.landlord.id, 'visit_created');
      const matching = notifications.find((row) => payloadRecord(row).visit_id === visit.id);
      expect(matching).toBeDefined();
      expect(payloadRecord(matching ?? notifications[0])).toMatchObject({
        visit_id: visit.id,
        listing_id: listing.id,
        status: 'requested',
      });

      const audit = await findAudit('visit.created', visit.id);
      expect(audit).toMatchObject({
        actorId: actors.tenantA.id,
        action: 'visit.created',
        resourceType: 'property_visit',
        resourceId: visit.id,
      });
      expect(audit?.metadata).toMatchObject({
        listing_id: listing.id,
        unit_id: listing.unitIds[0],
        requested_time_slot: 'morning_0900_1200',
      });
    });

    it('rejects invalid visit requests (self, inactive, past/invalid date, bad slot/unit, unknown listing)', async () => {
      const activeListing = await createListing({ landlordId: actors.landlord.id });
      const pausedListing = await createListing({ landlordId: actors.landlord.id, status: 'paused' });
      const otherUnits = await createListing({
        landlordId: actors.landlord.id,
        units: [{ label: 'A' }, { label: 'B' }],
      });

      const self = await post(`${API}/visits`, actors.landlord.token, visitBody(activeListing.id));
      expect(self.status).toBe(422);
      expect(errorOf(self).code).toBe('SELF_VISIT');

      const inactive = await post(`${API}/visits`, actors.tenantA.token, visitBody(pausedListing.id));
      expect(inactive.status).toBe(422);
      expect(errorOf(inactive).code).toBe('LISTING_NOT_ACTIVE');

      const past = await post(`${API}/visits`, actors.tenantA.token, visitBody(activeListing.id, { requested_date: dateStr(-1) }));
      expect(past.status).toBe(422);
      expect(errorOf(past).details?.[0]?.field).toBe('requested_date');

      const impossible = await post(
        `${API}/visits`,
        actors.tenantA.token,
        visitBody(activeListing.id, { requested_date: '2026-02-31' }),
      );
      expect(impossible.status).toBe(400);
      expect(errorOf(impossible).code).toBe('VALIDATION_ERROR');

      const badSlot = await post(
        `${API}/visits`,
        actors.tenantA.token,
        visitBody(activeListing.id, { requested_time_slot: 'midnight' }),
      );
      expect(badSlot.status).toBe(400);

      const badUnit = await post(
        `${API}/visits`,
        actors.tenantA.token,
        visitBody(activeListing.id, { unit_id: otherUnits.unitIds[0] }),
      );
      expect(badUnit.status).toBe(422);
      expect(errorOf(badUnit).code).toBe('INVALID_UNIT');

      const missing = await post(`${API}/visits`, actors.tenantA.token, visitBody(randomUUID()));
      expect(missing.status).toBe(404);

      const anonymous = await post(`${API}/visits`, undefined, visitBody(activeListing.id));
      expect(anonymous.status).toBe(401);
    });

    it('prevents duplicate open requests for the same listing/date/slot and allows re-request after cancel', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const body = visitBody(listing.id, { requested_date: dateStr(4), requested_time_slot: 'afternoon_1200_1500' });
      const first = await post(`${API}/visits`, actors.tenantA.token, body);
      expect(first.status).toBe(201);
      const visit = dataOf<VisitResponse>(first);

      const duplicate = await post(`${API}/visits`, actors.tenantA.token, body);
      expect(duplicate.status).toBe(409);
      expect(errorOf(duplicate).code).toBe('DUPLICATE_VISIT');

      const otherSlot = await post(
        `${API}/visits`,
        actors.tenantA.token,
        { ...body, requested_time_slot: 'evening_1500_1800' },
      );
      expect(otherSlot.status).toBe(201);

      const cancel = await post(`${API}/visits/${visit.id}/cancel`, actors.tenantA.token, { reason: 'Plans changed' });
      expect(cancel.status).toBe(200);

      const again = await post(`${API}/visits`, actors.tenantA.token, body);
      expect(again.status).toBe(201);

      const dbOpen = await prisma.propertyVisit.count({
        where: {
          tenantId: actors.tenantA.id,
          listingId: listing.id,
          requestedDate: parseDateOnly(dateStr(4)) ?? new Date(0),
          requestedTimeSlot: 'afternoon_1200_1500',
          status: 'requested',
        },
      });
      expect(dbOpen).toBe(1);
      expect(
        await prisma.propertyVisit.count({
          where: { tenantId: actors.tenantA.id, listingId: listing.id, status: 'requested' },
        }),
      ).toBe(2);
    });

    it('lists only the caller visits with role/status/listing filters and cursor pagination', async () => {
      const listingA = await createListing({ landlordId: actors.landlord.id });
      const listingB = await createListing({ landlordId: actors.otherLandlord.id });
      const v1 = await post(`${API}/visits`, actors.tenantB.token, visitBody(listingA.id, { requested_date: dateStr(5) }));
      const v2 = await post(`${API}/visits`, actors.tenantB.token, visitBody(listingB.id, { requested_date: dateStr(6) }));
      expect(v1.status).toBe(201);
      expect(v2.status).toBe(201);
      const visit1 = dataOf<VisitResponse>(v1);
      const visit2 = dataOf<VisitResponse>(v2);
      await patch(`${API}/visits/${visit2.id}`, actors.otherLandlord.token, { action: 'accept' });

      const tenantList = await get(`${API}/visits`, actors.tenantB.token);
      expect(tenantList.status).toBe(200);
      const tenantItems = dataOf<VisitResponse[]>(tenantList);
      expect(tenantItems.map((item) => item.id).slice(0, 2)).toEqual([visit2.id, visit1.id]);
      expect(tenantItems.every((item) => item.counterpart === undefined)).toBe(true);

      const landlordList = await get(`${API}/visits`, actors.landlord.token);
      expect(dataOf<VisitResponse[]>(landlordList).some((item) => item.id === visit1.id)).toBe(true);
      expect(dataOf<VisitResponse[]>(landlordList).some((item) => item.id === visit2.id)).toBe(false);

      const filtered = await get(
        `${API}/visits?role=tenant&status=accepted&listing_id=${listingB.id}`,
        actors.tenantB.token,
      );
      expect(dataOf<VisitResponse[]>(filtered).map((item) => item.id)).toContain(visit2.id);
      expect(dataOf<VisitResponse[]>(filtered).every((item) => item.status === 'accepted')).toBe(true);

      const page1 = await get(`${API}/visits?role=tenant&limit=1`, actors.tenantB.token);
      expect(page1.status).toBe(200);
      const firstPage = dataOf<VisitResponse[]>(page1);
      expect(firstPage).toHaveLength(1);
      expect(firstPage[0]?.id).toBe(visit2.id);
      const nextCursor = metaOf(page1).next_cursor;
      expect(nextCursor).toBeTruthy();
      const page2 = await get(
        `${API}/visits?role=tenant&limit=1&cursor=${encodeURIComponent(nextCursor ?? '')}`,
        actors.tenantB.token,
      );
      expect(dataOf<VisitResponse[]>(page2)[0]?.id).toBe(visit1.id);

      const outsider = await get(`${API}/visits/${visit1.id}`, actors.tenantA.token);
      expect(outsider.status).toBe(404);
      const participantDetail = await get(`${API}/visits/${visit1.id}`, actors.tenantB.token);
      expect(participantDetail.status).toBe(200);
      expect(dataOf<VisitResponse>(participantDetail).counterpart?.id).toBe(actors.landlord.id);

      const forbidden = await patch(`${API}/visits/${visit1.id}`, actors.tenantA.token, { action: 'accept' });
      expect(forbidden.status).toBe(404);

      const badCursor = await get(`${API}/visits?cursor=not-a-cursor`, actors.tenantB.token);
      expect(badCursor.status).toBe(400);
    });

    it('enforces the visit state machine, role rules, notifications and audit logs', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });

      const created = await post(`${API}/visits`, actors.tenantA.token, visitBody(listing.id, { requested_date: dateStr(7) }));
      expect(created.status).toBe(201);
      const visit = dataOf<VisitResponse>(created);

      const tenantAccept = await patch(`${API}/visits/${visit.id}`, actors.tenantA.token, { action: 'accept' });
      expect(tenantAccept.status).toBe(403);

      const invalidComplete = await patch(`${API}/visits/${visit.id}`, actors.tenantA.token, { action: 'complete' });
      expect(invalidComplete.status).toBe(400);
      expect(errorOf(invalidComplete).code).toBe('INVALID_STATE_TRANSITION');

      const accepted = await patch(`${API}/visits/${visit.id}`, actors.landlord.token, { action: 'accept' });
      expect(accepted.status).toBe(200);
      expect(dataOf<VisitResponse>(accepted).status).toBe('accepted');
      expect(await findAudit('visit.accepted', visit.id)).toMatchObject({ actorId: actors.landlord.id });
      const acceptNotifications = await notificationsFor(actors.tenantA.id, 'visit_updated');
      expect(acceptNotifications.some((row) => payloadRecord(row).visit_id === visit.id && payloadRecord(row).status === 'accepted')).toBe(true);

      const complete = await patch(`${API}/visits/${visit.id}`, actors.tenantA.token, { action: 'complete' });
      expect(complete.status).toBe(200);
      expect(dataOf<VisitResponse>(complete).status).toBe('completed');
      expect(await findAudit('visit.completed', visit.id)).toMatchObject({ actorId: actors.tenantA.id });
      const cancelCompleted = await post(`${API}/visits/${visit.id}/cancel`, actors.tenantA.token);
      expect(cancelCompleted.status).toBe(400);
      expect(errorOf(cancelCompleted).code).toBe('INVALID_STATE_TRANSITION');
      const completeAgain = await patch(`${API}/visits/${visit.id}`, actors.landlord.token, { action: 'complete' });
      expect(completeAgain.status).toBe(400);

      const toReject = dataOf<VisitResponse>(
        await post(`${API}/visits`, actors.tenantA.token, visitBody(listing.id, { requested_date: dateStr(8) })),
      );
      const rejected = await patch(`${API}/visits/${toReject.id}`, actors.landlord.token, {
        action: 'reject',
        reason: '  Landlord unavailable  ',
      });
      expect(rejected.status).toBe(200);
      expect(dataOf<VisitResponse>(rejected)).toMatchObject({
        status: 'rejected',
        response_note: 'Landlord unavailable',
      });
      expect(await findAudit('visit.rejected', toReject.id)).toBeDefined();
      const acceptRejected = await patch(`${API}/visits/${toReject.id}`, actors.landlord.token, { action: 'accept' });
      expect(acceptRejected.status).toBe(400);

      const toReschedule = dataOf<VisitResponse>(
        await post(`${API}/visits`, actors.tenantA.token, visitBody(listing.id, { requested_date: dateStr(9) })),
      );
      const missingSlot = await patch(`${API}/visits/${toReschedule.id}`, actors.landlord.token, {
        action: 'reschedule',
        proposed_date: dateStr(11),
      });
      expect(missingSlot.status).toBe(400);
      expect(errorOf(missingSlot).code).toBe('VALIDATION_ERROR');
      const pastProposal = await patch(`${API}/visits/${toReschedule.id}`, actors.landlord.token, {
        action: 'reschedule',
        proposed_date: dateStr(-1),
        proposed_time_slot: 'evening_1500_1800',
      });
      expect(pastProposal.status).toBe(422);

      const rescheduled = await patch(`${API}/visits/${toReschedule.id}`, actors.landlord.token, {
        action: 'reschedule',
        proposed_date: dateStr(11),
        proposed_time_slot: 'evening_1500_1800',
        note: 'Evening works better',
      });
      expect(rescheduled.status).toBe(200);
      expect(dataOf<VisitResponse>(rescheduled)).toMatchObject({
        status: 'rescheduled',
        proposed_date: dateStr(11),
        proposed_time_slot: 'evening_1500_1800',
        response_note: 'Evening works better',
      });
      expect(await findAudit('visit.rescheduled', toReschedule.id)).toBeDefined();

      const landlordAcceptRescheduled = await patch(`${API}/visits/${toReschedule.id}`, actors.landlord.token, {
        action: 'accept',
      });
      expect(landlordAcceptRescheduled.status).toBe(400);
      const tenantReschedule = await patch(`${API}/visits/${toReschedule.id}`, actors.tenantA.token, {
        action: 'reschedule',
        proposed_date: dateStr(12),
        proposed_time_slot: 'flexible',
      });
      expect(tenantReschedule.status).toBe(403);

      const adopted = await patch(`${API}/visits/${toReschedule.id}`, actors.tenantA.token, {
        action: 'accept_reschedule',
      });
      expect(adopted.status).toBe(200);
      expect(dataOf<VisitResponse>(adopted)).toMatchObject({
        status: 'accepted',
        requested_date: dateStr(11),
        requested_time_slot: 'evening_1500_1800',
        proposed_date: null,
        proposed_time_slot: null,
      });
      expect(await findAudit('visit.reschedule_accepted', toReschedule.id)).toMatchObject({
        actorId: actors.tenantA.id,
      });

      const toCancel = dataOf<VisitResponse>(
        await post(`${API}/visits`, actors.tenantA.token, visitBody(listing.id, { requested_date: dateStr(13) })),
      );
      const cancelled = await post(`${API}/visits/${toCancel.id}/cancel`, actors.landlord.token, {
        reason: 'Tenant asked to cancel',
      });
      expect(cancelled.status).toBe(200);
      expect(dataOf<VisitResponse>(cancelled)).toMatchObject({
        status: 'cancelled',
        cancellation_reason: 'Tenant asked to cancel',
      });
      expect(await findAudit('visit.cancelled', toCancel.id)).toMatchObject({ actorId: actors.landlord.id });
      const cancelAgain = await post(`${API}/visits/${toCancel.id}/cancel`, actors.landlord.token);
      expect(cancelAgain.status).toBe(400);
      const outsiderCancel = await post(`${API}/visits/${toCancel.id}/cancel`, actors.tenantB.token);
      expect(outsiderCancel.status).toBe(404);
    });

    it('respects in-app notification preferences when creating notifications', async () => {
      const listing = await createListing({ landlordId: actors.otherLandlord.id });
      await prisma.notificationPreference.upsert({
        where: { userId: actors.otherLandlord.id },
        create: { userId: actors.otherLandlord.id, prefs: { visit_created: { in_app: false } } },
        update: { prefs: { visit_created: { in_app: false } } },
      });
      try {
        const created = await post(
          `${API}/visits`,
          actors.tenantA.token,
          visitBody(listing.id, { requested_date: dateStr(14) }),
        );
        expect(created.status).toBe(201);
        const visit = dataOf<VisitResponse>(created);
        const all = await notificationsFor(actors.otherLandlord.id, 'visit_created');
        expect(all.some((row) => payloadRecord(row).visit_id === visit.id)).toBe(false);
      } finally {
        await prisma.notificationPreference.deleteMany({ where: { userId: actors.otherLandlord.id } });
      }
    });
  });

  describe('applications', () => {
    it('creates a pending single-unit application with expiry, notification and audit trail', async () => {
      const listing = await createListing({
        landlordId: actors.landlord.id,
        securityDepositPaise: 5_000_000n,
        maintenanceChargePaise: 150_000n,
        maintenanceFrequency: 'monthly',
      });
      const before = Date.now();
      const res = await post(
        `${API}/applications`,
        actors.tenantA.token,
        applicationBody(listing.id, { tenant_message: '  We are a family of three  ' }),
      );
      expect(res.status).toBe(201);
      const application = dataOf<ApplicationResponse>(res);
      expect(application.application_status).toBe('pending');
      expect(application.unit_id).toBe(listing.unitIds[0]);
      expect(application.unit_label).toBe('Whole flat');
      expect(application.tenant_message).toBe('We are a family of three');
      expect(application.listing.monthly_rent_paise).toBe(2_500_000);
      expect(application.counterpart?.id).toBe(actors.landlord.id);
      expect(application.exact_address).toBeNull();
      expect(application.decision_note).toBeNull();
      expect(application.decided_at).toBeNull();
      expect(application.proposed_rent_paise).toBe(2_400_000);
      expect(application.proposed_duration_months).toBe(11);
      const expiresAt = isoInstant(application.expires_at ?? '');
      const validityMs = config.applicationValidityDays * 24 * 60 * 60 * 1000;
      expect(expiresAt).toBeGreaterThanOrEqual(before + validityMs - 60_000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + validityMs + 60_000);

      const notifications = await notificationsFor(actors.landlord.id, 'application_created');
      const matching = notifications.find((row) => payloadRecord(row).application_id === application.id);
      expect(matching).toBeDefined();
      expect(payloadRecord(matching ?? notifications[0])).toMatchObject({
        application_id: application.id,
        listing_id: listing.id,
        unit_id: listing.unitIds[0],
        status: 'pending',
      });

      const audit = await findAudit('application.created', application.id);
      expect(audit).toMatchObject({
        actorId: actors.tenantA.id,
        resourceType: 'rental_application',
        resourceId: application.id,
      });
      expect(audit?.metadata).toMatchObject({
        listing_id: listing.id,
        unit_id: listing.unitIds[0],
        proposed_duration_months: 11,
        proposed_rent_paise: 2_400_000,
      });
    });

    it('validates application creation rules (self, inactive, dates, multi-unit, ranges, unknown)', async () => {
      const activeListing = await createListing({ landlordId: actors.landlord.id });
      const pausedListing = await createListing({ landlordId: actors.landlord.id, status: 'paused' });
      const futureListing = await createListing({
        landlordId: actors.landlord.id,
        availableFrom: daysFromToday(20),
      });
      const multiListing = await createListing({
        landlordId: actors.landlord.id,
        units: [{ label: 'Room A' }, { label: 'Room B' }],
      });

      const self = await post(`${API}/applications`, actors.landlord.token, applicationBody(activeListing.id));
      expect(self.status).toBe(422);
      expect(errorOf(self).code).toBe('SELF_APPLICATION');

      const inactive = await post(`${API}/applications`, actors.tenantA.token, applicationBody(pausedListing.id));
      expect(inactive.status).toBe(422);
      expect(errorOf(inactive).code).toBe('LISTING_NOT_ACTIVE');

      const pastMoveIn = await post(
        `${API}/applications`,
        actors.tenantA.token,
        applicationBody(activeListing.id, { proposed_move_in_date: dateStr(-1) }),
      );
      expect(pastMoveIn.status).toBe(422);
      expect(errorOf(pastMoveIn).code).toBe('MOVE_IN_DATE_UNAVAILABLE');

      const beforeAvailable = await post(
        `${API}/applications`,
        actors.tenantA.token,
        applicationBody(futureListing.id, { proposed_move_in_date: dateStr(19) }),
      );
      expect(beforeAvailable.status).toBe(422);
      expect(errorOf(beforeAvailable).code).toBe('MOVE_IN_DATE_UNAVAILABLE');

      const onAvailable = await post(
        `${API}/applications`,
        actors.tenantA.token,
        applicationBody(futureListing.id, { proposed_move_in_date: dateStr(20) }),
      );
      expect(onAvailable.status).toBe(201);
      const futureApp = dataOf<ApplicationResponse>(onAvailable);
      expect(futureApp.proposed_move_in_date).toBe(dateStr(20));
      await post(`${API}/applications/${futureApp.id}/withdraw`, actors.tenantA.token);

      const missingUnit = await post(`${API}/applications`, actors.tenantB.token, applicationBody(multiListing.id));
      expect(missingUnit.status).toBe(422);
      expect(errorOf(missingUnit).code).toBe('UNIT_REQUIRED');

      const badUnit = await post(
        `${API}/applications`,
        actors.tenantB.token,
        applicationBody(multiListing.id, { unit_id: randomUUID() }),
      );
      expect(badUnit.status).toBe(422);
      expect(errorOf(badUnit).code).toBe('INVALID_UNIT');

      const foreignUnit = await post(
        `${API}/applications`,
        actors.tenantB.token,
        applicationBody(multiListing.id, { unit_id: activeListing.unitIds[0] }),
      );
      expect(foreignUnit.status).toBe(422);
      expect(errorOf(foreignUnit).code).toBe('INVALID_UNIT');

      for (const overrides of [
        { proposed_duration_months: 0 },
        { proposed_duration_months: 61 },
        { proposed_rent_paise: -1 },
        { tenant_message: 'x'.repeat(1501) },
        { proposed_move_in_date: '2026-02-31' },
      ]) {
        const bad = await post(
          `${API}/applications`,
          actors.tenantB.token,
          applicationBody(activeListing.id, overrides),
        );
        expect(bad.status).toBe(400);
        expect(errorOf(bad).code).toBe('VALIDATION_ERROR');
      }

      const unknown = await post(`${API}/applications`, actors.tenantB.token, applicationBody(randomUUID()));
      expect(unknown.status).toBe(404);

      const anonymous = await post(`${API}/applications`, undefined, applicationBody(activeListing.id));
      expect(anonymous.status).toBe(401);
    });

    it('prevents duplicate active applications per unit and allows reapply after withdraw or on another unit', async () => {
      const listing = await createListing({
        landlordId: actors.landlord.id,
        units: [{ label: 'Room A' }, { label: 'Room B' }],
      });
      const body = applicationBody(listing.id, { unit_id: listing.unitIds[0] });
      const first = await post(`${API}/applications`, actors.tenantA.token, body);
      expect(first.status).toBe(201);
      const application = dataOf<ApplicationResponse>(first);

      const duplicate = await post(`${API}/applications`, actors.tenantA.token, body);
      expect(duplicate.status).toBe(409);
      expect(errorOf(duplicate).code).toBe('DUPLICATE_APPLICATION');

      const otherUnit = await post(
        `${API}/applications`,
        actors.tenantA.token,
        applicationBody(listing.id, { unit_id: listing.unitIds[1] }),
      );
      expect(otherUnit.status).toBe(201);

      const withdraw = await post(`${API}/applications/${application.id}/withdraw`, actors.tenantA.token);
      expect(withdraw.status).toBe(200);
      expect(dataOf<ApplicationResponse>(withdraw).application_status).toBe('withdrawn');

      const reapplyOnSameUnit = await post(
        `${API}/applications`,
        actors.tenantA.token,
        applicationBody(listing.id, { unit_id: listing.unitIds[0], proposed_rent_paise: 2_100_000 }),
      );
      expect(reapplyOnSameUnit.status).toBe(201);
    });

    it('lets the tenant edit a pending application, and gates review/withdraw transitions with role checks', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const created = await post(
        `${API}/applications`,
        actors.tenantB.token,
        applicationBody(listing.id, { tenant_message: 'Original message' }),
      );
      expect(created.status).toBe(201);
      const application = dataOf<ApplicationResponse>(created);

      const outsiderEdit = await patch(`${API}/applications/${application.id}`, actors.tenantC.token, {
        tenant_message: 'Hijack',
      });
      expect(outsiderEdit.status).toBe(404);

      const emptyEdit = await patch(`${API}/applications/${application.id}`, actors.tenantB.token, {});
      expect(emptyEdit.status).toBe(400);
      expect(errorOf(emptyEdit).code).toBe('VALIDATION_ERROR');

      const landlordFields = await patch(`${API}/applications/${application.id}`, actors.landlord.token, {
        tenant_message: 'Landlord cannot edit',
      });
      expect(landlordFields.status).toBe(400);

      const mixedAction = await patch(`${API}/applications/${application.id}`, actors.landlord.token, {
        action: 'start_review',
        proposed_rent_paise: 1,
      });
      expect(mixedAction.status).toBe(400);

      const tenantStartReview = await patch(`${API}/applications/${application.id}`, actors.tenantB.token, {
        action: 'start_review',
      });
      expect(tenantStartReview.status).toBe(403);

      const pastEdit = await patch(`${API}/applications/${application.id}`, actors.tenantB.token, {
        proposed_move_in_date: dateStr(-2),
      });
      expect(pastEdit.status).toBe(422);
      expect(errorOf(pastEdit).code).toBe('MOVE_IN_DATE_UNAVAILABLE');

      const edited = await patch(`${API}/applications/${application.id}`, actors.tenantB.token, {
        tenant_message: '  Updated message  ',
        proposed_rent_paise: 2_300_000,
        proposed_duration_months: 6,
      });
      expect(edited.status).toBe(200);
      expect(dataOf<ApplicationResponse>(edited)).toMatchObject({
        tenant_message: 'Updated message',
        proposed_rent_paise: 2_300_000,
        proposed_duration_months: 6,
        application_status: 'pending',
      });
      const updateAudit = await findAudit('application.updated', application.id);
      expect(updateAudit?.metadata).toMatchObject({
        changed_fields: ['tenant_message', 'proposed_duration_months', 'proposed_rent_paise'],
      });
      const landlordNotifications = await notificationsFor(actors.landlord.id, 'application_updated');
      expect(landlordNotifications.some((row) => payloadRecord(row).application_id === application.id)).toBe(true);

      const cleared = await patch(`${API}/applications/${application.id}`, actors.tenantB.token, {
        tenant_message: '   ',
      });
      expect(cleared.status).toBe(200);
      expect(dataOf<ApplicationResponse>(cleared).tenant_message).toBeNull();

      const startReview = await patch(`${API}/applications/${application.id}`, actors.landlord.token, {
        action: 'start_review',
      });
      expect(startReview.status).toBe(200);
      expect(dataOf<ApplicationResponse>(startReview).application_status).toBe('under_review');
      expect(await findAudit('application.review_started', application.id)).toMatchObject({
        actorId: actors.landlord.id,
      });
      const tenantNotifications = await notificationsFor(actors.tenantB.id, 'application_updated');
      expect(
        tenantNotifications.some(
          (row) => payloadRecord(row).application_id === application.id && payloadRecord(row).status === 'under_review',
        ),
      ).toBe(true);

      const startReviewAgain = await patch(`${API}/applications/${application.id}`, actors.landlord.token, {
        action: 'start_review',
      });
      expect(startReviewAgain.status).toBe(400);
      expect(errorOf(startReviewAgain).code).toBe('INVALID_STATE_TRANSITION');

      const editUnderReview = await patch(`${API}/applications/${application.id}`, actors.tenantB.token, {
        proposed_rent_paise: 2_100_000,
      });
      expect(editUnderReview.status).toBe(400);
      expect(errorOf(editUnderReview).code).toBe('INVALID_STATE_TRANSITION');

      const landlordWithdraw = await post(`${API}/applications/${application.id}/withdraw`, actors.landlord.token);
      expect(landlordWithdraw.status).toBe(403);

      const withdrawn = await post(`${API}/applications/${application.id}/withdraw`, actors.tenantB.token);
      expect(withdrawn.status).toBe(200);
      expect(dataOf<ApplicationResponse>(withdrawn).application_status).toBe('withdrawn');
      expect(await findAudit('application.withdrawn', application.id)).toMatchObject({ actorId: actors.tenantB.id });
      const withdrawNotifications = await notificationsFor(actors.landlord.id, 'application_updated');
      expect(
        withdrawNotifications.some(
          (row) => payloadRecord(row).application_id === application.id && payloadRecord(row).status === 'withdrawn',
        ),
      ).toBe(true);

      const withdrawAgain = await post(`${API}/applications/${application.id}/withdraw`, actors.tenantB.token);
      expect(withdrawAgain.status).toBe(400);
      const editWithdrawn = await patch(`${API}/applications/${application.id}`, actors.tenantB.token, {
        proposed_rent_paise: 2_000_000,
      });
      expect(editWithdrawn.status).toBe(400);
    });

    it('lets only the listing landlord reject an application; notifies the tenant and records the reason', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const created = await post(`${API}/applications`, actors.tenantA.token, applicationBody(listing.id));
      const application = dataOf<ApplicationResponse>(created);

      const tenantReject = await post(`${API}/applications/${application.id}/reject`, actors.tenantA.token);
      expect(tenantReject.status).toBe(403);
      const outsiderReject = await post(`${API}/applications/${application.id}/reject`, actors.tenantC.token);
      expect(outsiderReject.status).toBe(404);

      const rejected = await post(`${API}/applications/${application.id}/reject`, actors.landlord.token, {
        reason: '  Not suitable for a family  ',
      });
      expect(rejected.status).toBe(200);
      const body = dataOf<ApplicationResponse>(rejected);
      expect(body.application_status).toBe('rejected');
      expect(body.decision_note).toBe('Not suitable for a family');
      expect(body.decided_at).not.toBeNull();
      expect(body.exact_address).toBeNull();

      const audit = await findAudit('application.rejected', application.id);
      expect(audit).toMatchObject({ actorId: actors.landlord.id });
      expect(audit?.metadata).toMatchObject({ reason: 'Not suitable for a family', status: 'rejected' });

      const tenantNotifications = await notificationsFor(actors.tenantA.id, 'application_updated');
      expect(
        tenantNotifications.some(
          (row) => payloadRecord(row).application_id === application.id && payloadRecord(row).status === 'rejected',
        ),
      ).toBe(true);

      const acceptRejected = await post(`${API}/applications/${application.id}/accept`, actors.landlord.token);
      expect(acceptRejected.status).toBe(400);
      expect(errorOf(acceptRejected).code).toBe('INVALID_STATE_TRANSITION');
      const rejectAgain = await post(`${API}/applications/${application.id}/reject`, actors.landlord.token);
      expect(rejectAgain.status).toBe(400);
    });

    it('accepts an application atomically: pending_agreement tenancy snapshot, notifications, audit and address reveal', async () => {
      const listing = await createListing({
        landlordId: actors.landlord.id,
        monthlyRentPaise: 2_500_000n,
        securityDepositPaise: 5_000_000n,
        maintenanceChargePaise: 150_000n,
        maintenanceFrequency: 'monthly',
      });
      const moveIn = formatDateOnly(firstDayOfNextMonth());
      const created = await post(
        `${API}/applications`,
        actors.tenantA.token,
        applicationBody(listing.id, {
          proposed_move_in_date: moveIn,
          proposed_duration_months: 1,
          proposed_rent_paise: 2_450_000,
          tenant_message: 'Ready to move in',
        }),
      );
      expect(created.status).toBe(201);
      const application = dataOf<ApplicationResponse>(created);

      const tenantView = await get(`${API}/applications/${application.id}`, actors.tenantA.token);
      expect(tenantView.status).toBe(200);
      expect(dataOf<ApplicationResponse>(tenantView).exact_address).toBeNull();
      expect(dataOf<ApplicationResponse>(tenantView).tenant_message).toBe('Ready to move in');

      const outsiderView = await get(`${API}/applications/${application.id}`, actors.tenantC.token);
      expect(outsiderView.status).toBe(404);

      const tenantAccept = await post(`${API}/applications/${application.id}/accept`, actors.tenantA.token);
      expect(tenantAccept.status).toBe(403);

      const outsiderAccept = await post(`${API}/applications/${application.id}/accept`, actors.tenantC.token);
      expect(outsiderAccept.status).toBe(404);

      const accepted = await post(`${API}/applications/${application.id}/accept`, actors.landlord.token);
      expect(accepted.status).toBe(200);
      const result = dataOf<{ application: ApplicationResponse; tenancy: TenancyResponse }>(accepted);
      expect(result.application.application_status).toBe('accepted');
      expect(result.application.decided_at).not.toBeNull();
      expect(result.application.exact_address).toMatchObject({
        address_line: 'Flat 4B, Secret Residency, 12th Main',
        city: 'Bengaluru',
        postal_code: '560038',
      });
      expect(result.application.counterpart?.id).toBe(actors.tenantA.id);

      const expectedEnd = leaseEndDate(parseDateOnly(moveIn) ?? new Date(0), 1);
      expect(result.tenancy).toMatchObject({
        listing_id: listing.id,
        unit_id: listing.unitIds[0],
        tenant_id: actors.tenantA.id,
        landlord_id: actors.landlord.id,
        application_id: application.id,
        start_date: moveIn,
        end_date: formatDateOnly(expectedEnd),
        monthly_rent_paise: 2_500_000,
        security_deposit_paise: 5_000_000,
        maintenance_charge_paise: 150_000,
        maintenance_frequency: 'monthly',
        tenancy_status: 'pending_agreement',
      });
      expect(result.tenancy.terms).toMatchObject({
        house_rules: 'No smoking indoors.',
        utilities_included: false,
        utilities_notes: 'Billed at actuals.',
        minimum_stay_months: 6,
        occupancy_limit: 4,
        proposed_duration_months: 1,
      });

      const tenancyRow = await prisma.tenancy.findUnique({ where: { id: result.tenancy.id } });
      expect(tenancyRow?.tenancyStatus).toBe('pending_agreement');
      expect(tenancyRow?.agreementStatus).toBe('not_uploaded');
      expect(tenancyRow?.endDate ? formatDateOnly(tenancyRow.endDate) : null).toBe(formatDateOnly(expectedEnd));

      const tenantNotifications = await notificationsFor(actors.tenantA.id);
      const appNotification = tenantNotifications.find(
        (row) => row.type === 'application_updated' && payloadRecord(row).application_id === application.id,
      );
      expect(appNotification).toBeDefined();
      expect(payloadRecord(appNotification ?? tenantNotifications[0])).toMatchObject({
        status: 'accepted',
        tenancy_id: result.tenancy.id,
      });
      const tenancyNotification = tenantNotifications.find(
        (row) => row.type === 'tenancy_updated' && payloadRecord(row).tenancy_id === result.tenancy.id,
      );
      expect(tenancyNotification).toBeDefined();

      expect(await findAudit('application.accepted', application.id)).toMatchObject({
        actorId: actors.landlord.id,
        resourceType: 'rental_application',
      });
      const tenancyAudit = await findAudit('tenancy.created', result.tenancy.id);
      expect(tenancyAudit).toMatchObject({ actorId: actors.landlord.id, resourceType: 'tenancy' });
      expect(tenancyAudit?.metadata).toMatchObject({
        application_id: application.id,
        listing_id: listing.id,
        unit_id: listing.unitIds[0],
      });

      const tenantAfter = await get(`${API}/applications/${application.id}`, actors.tenantA.token);
      expect(dataOf<ApplicationResponse>(tenantAfter).exact_address?.postal_code).toBe('560038');
      const landlordAfter = await get(`${API}/applications/${application.id}`, actors.landlord.token);
      expect(dataOf<ApplicationResponse>(landlordAfter).exact_address?.address_line).toBe(
        'Flat 4B, Secret Residency, 12th Main',
      );

      const acceptAgain = await post(`${API}/applications/${application.id}/accept`, actors.landlord.token);
      expect(acceptAgain.status).toBe(400);
      expect(errorOf(acceptAgain).code).toBe('INVALID_STATE_TRANSITION');
    });

    it('snapshots unit rent overrides and allows parallel tenancies on different units', async () => {
      const listing = await createListing({
        landlordId: actors.landlord.id,
        monthlyRentPaise: 2_000_000n,
        units: [{ label: 'Room A', monthlyRentOverridePaise: 3_000_000n }, { label: 'Room B' }],
      });
      const roomA = listing.units.find((unit) => unit.label === 'Room A');
      const roomB = listing.units.find((unit) => unit.label === 'Room B');
      expect(roomA && roomB).toBeTruthy();

      const appA = dataOf<ApplicationResponse>(
        await post(
          `${API}/applications`,
          actors.tenantA.token,
          applicationBody(listing.id, { unit_id: roomA?.id ?? '' }),
        ),
      );
      const appB = dataOf<ApplicationResponse>(
        await post(
          `${API}/applications`,
          actors.tenantB.token,
          applicationBody(listing.id, { unit_id: roomB?.id ?? '' }),
        ),
      );

      const acceptedA = await post(`${API}/applications/${appA.id}/accept`, actors.landlord.token);
      expect(acceptedA.status).toBe(200);
      expect(dataOf<{ tenancy: TenancyResponse }>(acceptedA).tenancy.monthly_rent_paise).toBe(3_000_000);
      const acceptedB = await post(`${API}/applications/${appB.id}/accept`, actors.landlord.token);
      expect(acceptedB.status).toBe(200);
      expect(dataOf<{ tenancy: TenancyResponse }>(acceptedB).tenancy.monthly_rent_paise).toBe(2_000_000);
    });

    it('serialises competing acceptances: exactly one winner, conflicts return 409 TENANCY_CONFLICT, non-overlap allowed', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const body = applicationBody(listing.id, {
        proposed_move_in_date: dateStr(30),
        proposed_duration_months: 6,
      });
      const appA = dataOf<ApplicationResponse>(await post(`${API}/applications`, actors.tenantA.token, body));
      const appB = dataOf<ApplicationResponse>(await post(`${API}/applications`, actors.tenantB.token, body));

      const [resA, resB] = await Promise.all([
        post(`${API}/applications/${appA.id}/accept`, actors.landlord.token),
        post(`${API}/applications/${appB.id}/accept`, actors.landlord.token),
      ]);
      const statuses = [resA.status, resB.status].sort((x, y) => x - y);
      expect(statuses).toEqual([200, 409]);
      const winnerResponse = resA.status === 200 ? resA : resB;
      const loserResponse = resA.status === 409 ? resA : resB;
      expect(errorOf(loserResponse).code).toBe('TENANCY_CONFLICT');
      const winner = dataOf<{ application: ApplicationResponse; tenancy: TenancyResponse }>(winnerResponse);
      const loserId = winner.application.id === appA.id ? appB.id : appA.id;
      const loserTenantId = loserId === appA.id ? actors.tenantA.id : actors.tenantB.id;

      const tenancies = await prisma.tenancy.findMany({ where: { listingId: listing.id } });
      expect(tenancies).toHaveLength(1);
      expect(tenancies[0]?.applicationId).toBe(winner.application.id);
      const loserRow = await prisma.rentalApplication.findUnique({ where: { id: loserId } });
      expect(loserRow?.applicationStatus).toBe('pending');

      const loserNotifications = await notificationsFor(loserTenantId, 'tenancy_updated');
      expect(loserNotifications.some((row) => payloadRecord(row).application_id === loserId)).toBe(false);

      const lateAccept = await post(`${API}/applications/${loserId}/accept`, actors.landlord.token);
      expect(lateAccept.status).toBe(409);
      expect(errorOf(lateAccept).code).toBe('TENANCY_CONFLICT');

      const nonOverlappingStart = formatDateOnly(addDays(parseDateOnly(winner.tenancy.end_date ?? dateStr(30)) ?? new Date(0), 1));
      const appC = dataOf<ApplicationResponse>(
        await post(`${API}/applications`, actors.tenantC.token, {
          listing_id: listing.id,
          proposed_move_in_date: nonOverlappingStart,
          proposed_duration_months: 1,
          proposed_rent_paise: 2_000_000,
        }),
      );
      const acceptedC = await post(`${API}/applications/${appC.id}/accept`, actors.landlord.token);
      expect(acceptedC.status).toBe(200);
      expect(dataOf<{ tenancy: TenancyResponse }>(acceptedC).tenancy.start_date).toBe(nonOverlappingStart);
      expect(await prisma.tenancy.count({ where: { listingId: listing.id } })).toBe(2);

      const conflictingApplication = await prisma.rentalApplication.create({
        data: {
          listingId: listing.id,
          unitId: listing.unitIds[0] ?? null,
          tenantId: actors.tenantA.id,
          landlordId: actors.landlord.id,
          proposedMoveInDate: parseDateOnly(dateStr(30)) ?? new Date(0),
          proposedDurationMonths: 2,
          proposedRentPaise: 2_000_000n,
          applicationStatus: 'accepted',
        },
      });
      let backstopError: unknown;
      try {
        await prisma.tenancy.create({
          data: {
            listingId: listing.id,
            unitId: listing.unitIds[0] ?? '',
            tenantId: actors.tenantA.id,
            landlordId: actors.landlord.id,
            applicationId: conflictingApplication.id,
            startDate: parseDateOnly(dateStr(30)) ?? new Date(0),
            endDate: parseDateOnly(nonOverlappingStart) ?? null,
            monthlyRentPaise: 2_000_000n,
            tenancyStatus: 'pending_agreement',
          },
        });
      } catch (error) {
        backstopError = error;
      }
      expect(backstopError).toBeDefined();
      expect(isTenancyConflictError(backstopError)).toBe(true);
    });

    it('lists applications with filters and cursor pagination and hides them from non-participants', async () => {
      const listingA = await createListing({ landlordId: actors.landlord.id });
      const listingB = await createListing({ landlordId: actors.otherLandlord.id });
      const appA = dataOf<ApplicationResponse>(
        await post(`${API}/applications`, actors.tenantA.token, applicationBody(listingA.id)),
      );
      const appB = dataOf<ApplicationResponse>(
        await post(`${API}/applications`, actors.tenantA.token, applicationBody(listingB.id)),
      );

      const tenantList = await get(`${API}/applications?role=tenant`, actors.tenantA.token);
      expect(tenantList.status).toBe(200);
      const items = dataOf<ApplicationResponse[]>(tenantList);
      expect(items.map((item) => item.id)).toContain(appA.id);
      expect(items.map((item) => item.id)).toContain(appB.id);
      expect(items.every((item) => item.tenant_id === actors.tenantA.id)).toBe(true);
      expect(items.every((item) => item.exact_address === undefined)).toBe(true);

      const landlordList = await get(`${API}/applications?role=landlord&listing_id=${listingA.id}`, actors.landlord.token);
      expect(dataOf<ApplicationResponse[]>(landlordList).map((item) => item.id)).toEqual([appA.id]);

      const otherLandlordList = await get(`${API}/applications?role=landlord&listing_id=${listingB.id}`, actors.otherLandlord.token);
      expect(dataOf<ApplicationResponse[]>(otherLandlordList).map((item) => item.id)).toEqual([appB.id]);

      const page1 = await get(`${API}/applications?role=tenant&limit=1`, actors.tenantA.token);
      expect(page1.status).toBe(200);
      const firstPage = dataOf<ApplicationResponse[]>(page1);
      expect(firstPage).toHaveLength(1);
      const cursor = metaOf(page1).next_cursor;
      expect(cursor).toBeTruthy();
      const page2 = await get(
        `${API}/applications?role=tenant&limit=1&cursor=${encodeURIComponent(cursor ?? '')}`,
        actors.tenantA.token,
      );
      expect(dataOf<ApplicationResponse[]>(page2)).toHaveLength(1);
      expect(dataOf<ApplicationResponse[]>(page2)[0]?.id).not.toBe(firstPage[0]?.id);

      const statusFiltered = await get(`${API}/applications?status=pending&listing_id=${listingA.id}`, actors.landlord.token);
      expect(dataOf<ApplicationResponse[]>(statusFiltered).map((item) => item.id)).toEqual([appA.id]);

      const outsiderList = await get(`${API}/applications`, actors.tenantC.token);
      expect(dataOf<ApplicationResponse[]>(outsiderList).some((item) => item.id === appA.id)).toBe(false);
      const outsiderDetail = await get(`${API}/applications/${appA.id}`, actors.tenantC.token);
      expect(outsiderDetail.status).toBe(404);

      const badCursor = await get(`${API}/applications?cursor=bad`, actors.tenantA.token);
      expect(badCursor.status).toBe(400);
    });

    it('expires overdue pending applications via the expiry service, frees the unique index and writes audit rows', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const created = await post(`${API}/applications`, actors.tenantA.token, applicationBody(listing.id));
      expect(created.status).toBe(201);
      const application = dataOf<ApplicationResponse>(created);

      const acceptedListing = await createListing({ landlordId: actors.landlord.id });
      const acceptedApp = dataOf<ApplicationResponse>(
        await post(`${API}/applications`, actors.tenantB.token, applicationBody(acceptedListing.id)),
      );
      const acceptRes = await post(`${API}/applications/${acceptedApp.id}/accept`, actors.landlord.token);
      expect(acceptRes.status).toBe(200);

      const past = new Date(Date.now() - 60_000);
      await prisma.rentalApplication.update({ where: { id: application.id }, data: { expiresAt: past } });
      await prisma.rentalApplication.update({ where: { id: acceptedApp.id }, data: { expiresAt: past } });

      const firstRun = await expiryService.expireOverdueApplications();
      expect(firstRun).toBeGreaterThanOrEqual(1);
      const expiredRow = await prisma.rentalApplication.findUnique({ where: { id: application.id } });
      expect(expiredRow?.applicationStatus).toBe('expired');
      const acceptedRow = await prisma.rentalApplication.findUnique({ where: { id: acceptedApp.id } });
      expect(acceptedRow?.applicationStatus).toBe('accepted');

      const audit = await findAudit('application.expired', application.id);
      expect(audit).toMatchObject({
        actorId: null,
        action: 'application.expired',
        resourceType: 'rental_application',
        resourceId: application.id,
      });
      expect(audit?.metadata).toMatchObject({ listing_id: listing.id, status: 'expired' });

      const secondRun = await expiryService.expireOverdueApplications();
      expect(secondRun).toBe(0);

      const reapply = await post(`${API}/applications`, actors.tenantA.token, applicationBody(listing.id));
      expect(reapply.status).toBe(201);
    });

    it('rejects expired applications for accept and never lets a non-participant read them', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const application = dataOf<ApplicationResponse>(
        await post(`${API}/applications`, actors.tenantB.token, applicationBody(listing.id)),
      );
      await prisma.rentalApplication.update({
        where: { id: application.id },
        data: { applicationStatus: 'expired' },
      });
      const accept = await post(`${API}/applications/${application.id}/accept`, actors.landlord.token);
      expect(accept.status).toBe(400);
      expect(errorOf(accept).code).toBe('INVALID_STATE_TRANSITION');
      const outsider = await get(`${API}/applications/${application.id}`, actors.tenantA.token);
      expect(outsider.status).toBe(404);
    });
  });

  describe('conversations & messages', () => {
    it('finds or creates a conversation per listing and tenant, persists the first message and notifies the landlord', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const created = await post(`${API}/conversations`, actors.tenantA.token, {
        listing_id: listing.id,
        message: '  Hello, is this available?  ',
      });
      expect(created.status).toBe(201);
      const conversation = dataOf<ConversationResponse>(created);
      expect(conversation.listing_id).toBe(listing.id);
      expect(conversation.tenant_id).toBe(actors.tenantA.id);
      expect(conversation.landlord_id).toBe(actors.landlord.id);
      expect(conversation.counterpart.id).toBe(actors.landlord.id);
      expect(conversation.unread_count).toBe(0);
      expect(conversation.last_message).toMatchObject({
        body: 'Hello, is this available?',
        sender_id: actors.tenantA.id,
        has_attachment: false,
      });
      expect(conversation.last_message_at).not.toBeNull();

      const messages = await prisma.message.findMany({ where: { conversationId: conversation.id } });
      expect(messages).toHaveLength(1);
      expect(messages[0]?.body).toBe('Hello, is this available?');
      expect(messages[0]?.readAt).toBeNull();

      const notifications = await notificationsFor(actors.landlord.id, 'message_new');
      const matching = notifications.find((row) => payloadRecord(row).conversation_id === conversation.id);
      expect(matching).toBeDefined();
      expect(payloadRecord(matching ?? notifications[0])).toMatchObject({
        conversation_id: conversation.id,
        message_id: messages[0]?.id,
        listing_id: listing.id,
      });
      expect(await findAudit('conversation.created', conversation.id)).toMatchObject({
        actorId: actors.tenantA.id,
      });

      const again = await post(`${API}/conversations`, actors.tenantA.token, { listing_id: listing.id });
      expect(again.status).toBe(200);
      expect(dataOf<ConversationResponse>(again).id).toBe(conversation.id);
      expect(dataOf<ConversationResponse>(again).last_message?.id).toBe(messages[0]?.id);
      expect(await prisma.conversation.count({ where: { listingId: listing.id } })).toBe(1);

      const selfConversation = await post(`${API}/conversations`, actors.landlord.token, { listing_id: listing.id });
      expect(selfConversation.status).toBe(422);
      expect(errorOf(selfConversation).code).toBe('SELF_CONVERSATION');

      const anonymous = await post(`${API}/conversations`, undefined, { listing_id: listing.id });
      expect(anonymous.status).toBe(401);
    });

    it('rejects new conversations on inactive listings but keeps existing conversations usable', async () => {
      const pausedListing = await createListing({ landlordId: actors.otherLandlord.id, status: 'paused' });
      const blocked = await post(`${API}/conversations`, actors.tenantA.token, { listing_id: pausedListing.id });
      expect(blocked.status).toBe(422);
      expect(errorOf(blocked).code).toBe('LISTING_NOT_ACTIVE');

      const listing = await createListing({ landlordId: actors.otherLandlord.id });
      const created = await post(`${API}/conversations`, actors.tenantA.token, {
        listing_id: listing.id,
        message: 'First message',
      });
      expect(created.status).toBe(201);
      const conversation = dataOf<ConversationResponse>(created);
      await prisma.listing.update({ where: { id: listing.id }, data: { status: 'paused' } });
      const again = await post(`${API}/conversations`, actors.tenantA.token, {
        listing_id: listing.id,
        message: 'Second message ignored on existing conversation',
      });
      expect(again.status).toBe(200);
      const existing = dataOf<ConversationResponse>(again);
      expect(existing.id).toBe(conversation.id);
      expect(await prisma.message.count({ where: { conversationId: conversation.id } })).toBe(1);
    });

    it('lists conversations with counterpart, last message preview, unread counts and NULLS LAST cursor pagination', async () => {
      const listing1 = await createListing({ landlordId: actors.landlord.id });
      const listing2 = await createListing({ landlordId: actors.otherLandlord.id });

      const conv1 = dataOf<ConversationResponse>(
        await post(`${API}/conversations`, actors.tenantB.token, {
          listing_id: listing1.id,
          message: `${'A'.repeat(200)} long first message body`,
        }),
      );
      const conv2 = dataOf<ConversationResponse>(
        await post(`${API}/conversations`, actors.tenantB.token, { listing_id: listing2.id }),
      );
      expect(conv2.last_message).toBeNull();

      const beforeReply = dataOf<ConversationResponse[]>(
        await get(`${API}/conversations`, actors.landlord.token),
      ).find((item) => item.id === conv1.id);
      expect(beforeReply?.last_message?.body.length).toBe(160);
      expect(beforeReply?.last_message?.body.endsWith('…')).toBe(true);

      const reply = await post(`${API}/conversations/${conv1.id}/messages`, actors.landlord.token, {
        body: 'Yes it is available',
      });
      expect(reply.status).toBe(201);

      const tenantList = await get(`${API}/conversations`, actors.tenantB.token);
      expect(tenantList.status).toBe(200);
      const items = dataOf<ConversationResponse[]>(tenantList);
      const first = items.find((item) => item.id === conv1.id);
      const second = items.find((item) => item.id === conv2.id);
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      expect(first?.unread_count).toBe(1);
      expect(first?.last_message).toMatchObject({ body: 'Yes it is available', sender_id: actors.landlord.id });
      expect(first?.counterpart.id).toBe(actors.landlord.id);
      expect(second?.unread_count).toBe(0);
      expect(second?.last_message).toBeNull();
      expect(second?.counterpart.id).toBe(actors.otherLandlord.id);
      expect(items.indexOf(first as ConversationResponse)).toBeLessThan(items.indexOf(second as ConversationResponse));

      const landlordList = await get(`${API}/conversations`, actors.landlord.token);
      const landlordItem = dataOf<ConversationResponse[]>(landlordList).find((item) => item.id === conv1.id);
      expect(landlordItem?.unread_count).toBe(1);
      expect(landlordItem?.last_message?.body).toBe('Yes it is available');
      expect(landlordItem?.counterpart.id).toBe(actors.tenantB.id);
      expect(landlordItem?.last_message?.body.length).toBeLessThanOrEqual(160);

      const preview = dataOf<ConversationResponse[]>(
        await get(`${API}/conversations`, actors.tenantB.token),
      ).find((item) => item.id === conv1.id)?.last_message?.body;
      expect(preview).toBe('Yes it is available');

      const page1 = await get(`${API}/conversations?limit=1`, actors.tenantB.token);
      expect(page1.status).toBe(200);
      const firstPage = dataOf<ConversationResponse[]>(page1);
      expect(firstPage).toHaveLength(1);
      expect(firstPage[0]?.id).toBe(conv1.id);
      const cursor = metaOf(page1).next_cursor;
      expect(cursor).toBeTruthy();
      const page2 = await get(`${API}/conversations?limit=1&cursor=${encodeURIComponent(cursor ?? '')}`, actors.tenantB.token);
      expect(page2.status).toBe(200);
      const secondPage = dataOf<ConversationResponse[]>(page2);
      expect(secondPage).toHaveLength(1);
      expect(secondPage[0]?.id).toBe(conv2.id);
      expect(metaOf(page2).next_cursor).toBeNull();

      const outsiderList = await get(`${API}/conversations`, actors.tenantC.token);
      expect(dataOf<ConversationResponse[]>(outsiderList).some((item) => item.id === conv1.id)).toBe(false);

      const badCursor = await get(`${API}/conversations?cursor=bad`, actors.tenantB.token);
      expect(badCursor.status).toBe(400);
    });

    it('sends messages with validation, participant checks, last_message_at updates and counterpart notifications', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const conversation = dataOf<ConversationResponse>(
        await post(`${API}/conversations`, actors.tenantA.token, { listing_id: listing.id }),
      );

      const sent = await post(`${API}/conversations/${conversation.id}/messages`, actors.tenantA.token, {
        body: '  Is parking included?  ',
      });
      expect(sent.status).toBe(201);
      const message = dataOf<MessageResponse>(sent);
      expect(message).toMatchObject({
        conversation_id: conversation.id,
        sender_id: actors.tenantA.id,
        body: 'Is parking included?',
        read_at: null,
        is_read: false,
        attachment_path: null,
      });
      const conversationRow = await prisma.conversation.findUnique({ where: { id: conversation.id } });
      expect(conversationRow?.lastMessageAt?.getTime()).toBeGreaterThanOrEqual(
        isoInstant(message.created_at),
      );

      const notifications = await notificationsFor(actors.landlord.id, 'message_new');
      expect(
        notifications.some(
          (row) => payloadRecord(row).conversation_id === conversation.id && payloadRecord(row).message_id === message.id,
        ),
      ).toBe(true);
      const ownNotifications = await notificationsFor(actors.tenantA.id, 'message_new');
      expect(ownNotifications.some((row) => payloadRecord(row).message_id === message.id)).toBe(false);

      const empty = await post(`${API}/conversations/${conversation.id}/messages`, actors.tenantA.token, { body: '   ' });
      expect(empty.status).toBe(400);
      const tooLong = await post(`${API}/conversations/${conversation.id}/messages`, actors.tenantA.token, {
        body: 'x'.repeat(4001),
      });
      expect(tooLong.status).toBe(400);
      const missingBody = await post(`${API}/conversations/${conversation.id}/messages`, actors.tenantA.token, {});
      expect(missingBody.status).toBe(400);
      const forbidden = await post(`${API}/conversations/${conversation.id}/messages`, actors.tenantC.token, {
        body: 'Let me in',
      });
      expect(forbidden.status).toBe(404);
      const unknown = await post(`${API}/conversations/${randomUUID()}/messages`, actors.tenantA.token, { body: 'Hi' });
      expect(unknown.status).toBe(404);
      const badId = await post(`${API}/conversations/not-a-uuid/messages`, actors.tenantA.token, { body: 'Hi' });
      expect(badId.status).toBe(400);
    });

    it('paginates message history and supports ascending after resync', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const conversation = dataOf<ConversationResponse>(
        await post(`${API}/conversations`, actors.tenantA.token, { listing_id: listing.id }),
      );
      const m1 = dataOf<MessageResponse>(
        await post(`${API}/conversations/${conversation.id}/messages`, actors.tenantA.token, { body: 'one' }),
      );
      const m2 = dataOf<MessageResponse>(
        await post(`${API}/conversations/${conversation.id}/messages`, actors.landlord.token, { body: 'two' }),
      );
      const m3 = dataOf<MessageResponse>(
        await post(`${API}/conversations/${conversation.id}/messages`, actors.tenantA.token, { body: 'three' }),
      );

      const history = await get(`${API}/conversations/${conversation.id}/messages?limit=2`, actors.tenantA.token);
      expect(history.status).toBe(200);
      expect(dataOf<MessageResponse[]>(history).map((message) => message.id)).toEqual([m3.id, m2.id]);
      expect(metaOf(history).direction).toBe('desc');
      const cursor = metaOf(history).next_cursor;
      expect(cursor).toBeTruthy();
      const historyPage2 = await get(
        `${API}/conversations/${conversation.id}/messages?limit=2&cursor=${encodeURIComponent(cursor ?? '')}`,
        actors.tenantA.token,
      );
      expect(historyPage2.status).toBe(200);
      expect(dataOf<MessageResponse[]>(historyPage2).map((message) => message.id)).toEqual([m1.id]);
      expect(metaOf(historyPage2).next_cursor).toBeNull();

      const after = await get(
        `${API}/conversations/${conversation.id}/messages?after=${m1.id}&limit=10`,
        actors.landlord.token,
      );
      expect(after.status).toBe(200);
      expect(dataOf<MessageResponse[]>(after).map((message) => message.id)).toEqual([m2.id, m3.id]);
      expect(metaOf(after).direction).toBe('asc');

      const afterPage1 = await get(
        `${API}/conversations/${conversation.id}/messages?after=${m1.id}&limit=1`,
        actors.landlord.token,
      );
      expect(dataOf<MessageResponse[]>(afterPage1).map((message) => message.id)).toEqual([m2.id]);
      const afterCursor = metaOf(afterPage1).next_cursor;
      expect(afterCursor).toBeTruthy();
      const afterPage2 = await get(
        `${API}/conversations/${conversation.id}/messages?limit=1&cursor=${encodeURIComponent(afterCursor ?? '')}`,
        actors.landlord.token,
      );
      expect(dataOf<MessageResponse[]>(afterPage2).map((message) => message.id)).toEqual([m3.id]);

      const conflictingMode = await get(
        `${API}/conversations/${conversation.id}/messages?after=${m1.id}&cursor=${encodeURIComponent(afterCursor ?? '')}`,
        actors.landlord.token,
      );
      expect(conflictingMode.status).toBe(400);

      const otherListing = await createListing({ landlordId: actors.landlord.id });
      const otherConversation = dataOf<ConversationResponse>(
        await post(`${API}/conversations`, actors.tenantA.token, { listing_id: otherListing.id }),
      );
      const foreignAfter = await get(
        `${API}/conversations/${otherConversation.id}/messages?after=${m1.id}`,
        actors.tenantA.token,
      );
      expect(foreignAfter.status).toBe(400);
      expect(errorOf(foreignAfter).details?.[0]?.field).toBe('after');

      const forbidden = await get(`${API}/conversations/${conversation.id}/messages`, actors.tenantC.token);
      expect(forbidden.status).toBe(404);
      const unknown = await get(`${API}/conversations/${randomUUID()}/messages`, actors.tenantA.token);
      expect(unknown.status).toBe(404);
    });

    it('marks counterpart messages read up to a message id and reflects unread counts on both sides', async () => {
      const listing = await createListing({ landlordId: actors.landlord.id });
      const conversation = dataOf<ConversationResponse>(
        await post(`${API}/conversations`, actors.tenantA.token, { listing_id: listing.id }),
      );
      const landlordMessage1 = dataOf<MessageResponse>(
        await post(`${API}/conversations/${conversation.id}/messages`, actors.landlord.token, { body: 'Hello tenant' }),
      );
      const landlordMessage2 = dataOf<MessageResponse>(
        await post(`${API}/conversations/${conversation.id}/messages`, actors.landlord.token, { body: 'Second note' }),
      );
      const landlordMessage3 = dataOf<MessageResponse>(
        await post(`${API}/conversations/${conversation.id}/messages`, actors.landlord.token, { body: 'Third note' }),
      );
      const tenantOwnMessage = dataOf<MessageResponse>(
        await post(`${API}/conversations/${conversation.id}/messages`, actors.tenantA.token, { body: 'Thanks!' }),
      );

      const tenantBefore = dataOf<ConversationResponse[]>(await get(`${API}/conversations`, actors.tenantA.token)).find(
        (item) => item.id === conversation.id,
      );
      expect(tenantBefore?.unread_count).toBe(3);

      const partial = await post(`${API}/conversations/${conversation.id}/read`, actors.tenantA.token, {
        message_id: landlordMessage2.id,
      });
      expect(partial.status).toBe(200);
      expect(dataOf<{ unread_count: number }>(partial).unread_count).toBe(1);

      const afterPartial = await prisma.message.findMany({
        where: { conversationId: conversation.id },
        select: { id: true, readAt: true },
      });
      const readById = new Map(afterPartial.map((row) => [row.id, row.readAt]));
      expect(readById.get(landlordMessage1.id)).not.toBeNull();
      expect(readById.get(landlordMessage2.id)).not.toBeNull();
      expect(readById.get(landlordMessage3.id)).toBeNull();
      expect(readById.get(tenantOwnMessage.id)).toBeNull();

      const full = await post(`${API}/conversations/${conversation.id}/read`, actors.tenantA.token);
      expect(full.status).toBe(200);
      expect(dataOf<{ unread_count: number }>(full).unread_count).toBe(0);
      const afterFull = await prisma.message.findMany({
        where: { conversationId: conversation.id },
        select: { id: true, readAt: true },
      });
      const fullReadBy = new Map(afterFull.map((row) => [row.id, row.readAt]));
      expect(fullReadBy.get(landlordMessage3.id)).not.toBeNull();
      expect(fullReadBy.get(tenantOwnMessage.id)).toBeNull();

      const tenantAfter = dataOf<ConversationResponse[]>(await get(`${API}/conversations`, actors.tenantA.token)).find(
        (item) => item.id === conversation.id,
      );
      expect(tenantAfter?.unread_count).toBe(0);

      const landlordBefore = dataOf<ConversationResponse[]>(await get(`${API}/conversations`, actors.landlord.token)).find(
        (item) => item.id === conversation.id,
      );
      expect(landlordBefore?.unread_count).toBe(1);
      const landlordRead = await post(`${API}/conversations/${conversation.id}/read`, actors.landlord.token, {});
      expect(landlordRead.status).toBe(200);
      expect(dataOf<{ unread_count: number }>(landlordRead).unread_count).toBe(0);
      const landlordOwnMessage = await prisma.message.findUnique({ where: { id: landlordMessage1.id } });
      expect(landlordOwnMessage?.readAt).not.toBeNull();
      const tenantMessageRow = await prisma.message.findUnique({ where: { id: tenantOwnMessage.id } });
      expect(tenantMessageRow?.readAt).not.toBeNull();

      const idempotent = await post(`${API}/conversations/${conversation.id}/read`, actors.tenantA.token);
      expect(idempotent.status).toBe(200);
      expect(dataOf<{ unread_count: number }>(idempotent).unread_count).toBe(0);

      const invalidMessage = await post(`${API}/conversations/${conversation.id}/read`, actors.tenantA.token, {
        message_id: randomUUID(),
      });
      expect(invalidMessage.status).toBe(400);
      expect(errorOf(invalidMessage).details?.[0]?.field).toBe('message_id');
      const forbidden = await post(`${API}/conversations/${conversation.id}/read`, actors.tenantC.token);
      expect(forbidden.status).toBe(404);
      const unknown = await post(`${API}/conversations/${randomUUID()}/read`, actors.tenantA.token);
      expect(unknown.status).toBe(404);
    });
  });
});
