import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { type Server } from 'node:http';
import { join } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { AccountStatus, TenancyStatus, UserRole } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { AppConfigService } from '../src/common/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RENT_RECORD_DISCLAIMER } from '../src/rent-records/rent-record-state';
import { StorageService } from '../src/storage';

jest.setTimeout(180000);

const API = '/api/v1';

interface Envelope<T> {
  data: T;
  meta?: { next_cursor: string | null; has_more: boolean; limit?: number };
}

interface ApiError {
  error: { code: string; message: string; details?: { field?: string; code?: string; issue?: string }[] };
}

interface Actor {
  id: string;
  authUserId: string;
  email: string;
  token: string;
}

interface ListingFixture {
  id: string;
  unitId: string;
}

interface TenancyFixture {
  id: string;
  listingId: string;
  unitId: string;
}

interface RentRecordBody {
  id: string;
  amount_paise: number;
  acknowledgement_status: string;
  reported_by: string;
  acknowledged_by: string | null;
  receipt_uploaded: boolean;
  receipt_url: string | null;
  disclaimer: string;
  replaces_record_id: string | null;
  [key: string]: unknown;
}

interface ReviewBody {
  id: string;
  tenancy_id: string;
  reviewee_id: string;
  reviewer: { display_name: string; avatar_url: string | null };
  rating: number;
  tenancy_duration_months: number;
}

interface ReportBody {
  id: string;
  status: string;
  resolution_note: string | null;
}

interface VerificationBody {
  user_id: string;
  verification_status: string;
  document_last4: string | null;
  document_url: string | null;
  review_note: string | null;
}

const PDF = Buffer.from('%PDF-1.4\n% rentok verification fixture\n');

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

function dataOf<T>(response: request.Response): T {
  return (response.body as Envelope<T>).data;
}

function errorOf(response: request.Response): ApiError['error'] {
  return (response.body as ApiError).error;
}

function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

describe('Phase 7: rent records, reviews, reports, admin and verification (integration)', () => {
  let app: INestApplication;
  let server: Server;
  let prisma: PrismaService;
  let config: AppConfigService;
  let landlord: Actor;
  let tenant: Actor;
  let outsider: Actor;
  let admin: Actor;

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

  async function createActor(
    role: UserRole,
    fullName: string,
    accountStatus: AccountStatus = 'active',
  ): Promise<Actor> {
    const user = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `phase7-${role}-${randomUUID().slice(0, 8)}@rentok.local`,
        role,
        accountStatus,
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

  async function createListing(landlordId: string, status: 'active' | 'paused' = 'active'): Promise<ListingFixture> {
    const listing = await prisma.listing.create({
      data: {
        landlordId,
        title: `Phase 7 listing ${randomUUID().slice(0, 6)}`,
        description: 'Phase 7 integration fixture listing with a single active unit.',
        propertyType: 'flat',
        listingCategory: 'private_unit',
        addressLine: 'Flat 7, Hidden Residency, 4th Cross',
        locality: 'Indiranagar',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        postalCode: '560038',
        latitude: 12.9716,
        longitude: 77.6412,
        monthlyRentPaise: 2_500_000n,
        securityDepositPaise: 5_000_000n,
        maintenanceChargePaise: 0n,
        maintenanceFrequency: 'none',
        bedrooms: 2,
        bathrooms: 2,
        furnishingStatus: 'semi_furnished',
        amenities: ['lift'],
        availableFrom: new Date(Date.UTC(2025, 0, 1)),
        minimumStayMonths: 6,
        occupancyLimit: 4,
        utilitiesIncluded: false,
        status,
        publishedAt: status === 'active' ? new Date() : null,
        requiresReview: false,
        units: { create: [{ label: 'Whole flat', unitType: 'entire_place' }] },
      },
      include: { units: true },
    });
    const unit = listing.units[0];
    if (!unit) {
      throw new Error('Fixture listing missing unit');
    }
    return { id: listing.id, unitId: unit.id };
  }

  async function createTenancy(options: {
    listing: ListingFixture;
    tenantId: string;
    landlordId: string;
    status: TenancyStatus;
    startDate?: Date;
    endDate?: Date | null;
  }): Promise<TenancyFixture> {
    const startDate = options.startDate ?? new Date(Date.UTC(2025, 0, 1));
    const endDate = options.endDate === undefined ? new Date(Date.UTC(2025, 11, 31)) : options.endDate;
    const application = await prisma.rentalApplication.create({
      data: {
        listingId: options.listing.id,
        unitId: options.listing.unitId,
        tenantId: options.tenantId,
        landlordId: options.landlordId,
        proposedMoveInDate: startDate,
        proposedDurationMonths: 12,
        proposedRentPaise: 2_500_000n,
        applicationStatus: 'accepted',
      },
    });
    const tenancy = await prisma.tenancy.create({
      data: {
        listingId: options.listing.id,
        unitId: options.listing.unitId,
        tenantId: options.tenantId,
        landlordId: options.landlordId,
        applicationId: application.id,
        startDate,
        endDate,
        monthlyRentPaise: 2_500_000n,
        securityDepositPaise: 5_000_000n,
        maintenanceChargePaise: 0n,
        maintenanceFrequency: 'none',
        agreementStatus: options.status === 'completed' ? 'signed' : 'not_uploaded',
        tenancyStatus: options.status,
        ...(options.status === 'completed' ? { activatedAt: startDate } : {}),
      },
    });
    return { id: tenancy.id, listingId: options.listing.id, unitId: options.listing.unitId };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    server = httpServer(app);
    prisma = app.get(PrismaService);
    config = app.get(AppConfigService);
    landlord = await createActor('landlord', 'Phase Seven Landlord');
    tenant = await createActor('tenant', 'Phase Seven Tenant');
    outsider = await createActor('tenant', 'Phase Seven Outsider');
    admin = await createActor('admin', 'Phase Seven Admin');
  });

  afterAll(async () => {
    if (!prisma) {
      return;
    }
    const userIds = [landlord?.id, tenant?.id, outsider?.id, admin?.id].filter(
      (id): id is string => id !== undefined,
    );
    if (userIds.length > 0) {
      const listings = await prisma.listing.findMany({
        where: { landlordId: { in: userIds } },
        select: { id: true },
      });
      const listingIds = listings.map((row) => row.id);
      await prisma.review.deleteMany({
        where: { OR: [{ reviewerId: { in: userIds } }, { revieweeId: { in: userIds } }] },
      });
      await prisma.rentRecord.deleteMany({ where: { reportedBy: { in: userIds } } });
      await prisma.report.deleteMany({
        where: {
          OR: [{ reporterId: { in: userIds } }, { reportedUserId: { in: userIds } }],
        },
      });
      await prisma.tenancy.deleteMany({
        where: {
          OR: [
            { tenantId: { in: userIds } },
            { landlordId: { in: userIds } },
            ...(listingIds.length > 0 ? [{ listingId: { in: listingIds } }] : []),
          ],
        },
      });
      await prisma.rentalApplication.deleteMany({
        where: {
          OR: [
            { tenantId: { in: userIds } },
            { landlordId: { in: userIds } },
            ...(listingIds.length > 0 ? [{ listingId: { in: listingIds } }] : []),
          ],
        },
      });
      await prisma.listing.deleteMany({ where: { landlordId: { in: userIds } } });
      await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.notificationPreference.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.auditLog.deleteMany({
        where: { OR: [{ actorId: { in: userIds } }, { resourceId: { in: userIds } }] },
      });
      await prisma.profile.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      if (outsider) {
        await rm(join(config.storageLocalDir, 'verification-documents', outsider.id), {
          recursive: true,
          force: true,
        });
      }
    }
    await app.close();
  });

  describe('admin account and verification tooling', () => {
    it('rejects non-admin access and returns admin users, stats and audit filters', async () => {
      const denied = await get(`${API}/admin/users`, tenant.token);
      expect(denied.status).toBe(403);

      const users = await get(`${API}/admin/users?q=Phase%20Seven%20Outsider`, admin.token);
      expect(users.status).toBe(200);
      const items = dataOf<{ id: string; auth_user_id: string; full_name?: string; profile: { full_name: string } }[]>(users);
      expect(items.some((item) => item.id === outsider.id && item.auth_user_id === outsider.authUserId)).toBe(true);

      const stats = await get(`${API}/admin/stats`, admin.token);
      expect(stats.status).toBe(200);
      expect(dataOf<Record<string, unknown>>(stats)).toMatchObject({
        users: { total: expect.any(Number) as number, active: expect.any(Number) as number },
        listings: { total: expect.any(Number) as number },
        applications: { by_status: { pending: expect.any(Number) as number } },
        tenancies: { active: expect.any(Number) as number },
        reports: { open: expect.any(Number) as number },
        new_users_7d: expect.any(Number) as number,
        new_listings_7d: expect.any(Number) as number,
      });
    });

    it('uploads, queues, signs and reviews identity verification', async () => {
      const submitted = await request(server)
        .post(`${API}/profiles/me/verification`)
        .set('authorization', `Bearer ${outsider.token}`)
        .field('document_type', 'pan')
        .field('document_number', 'ABCDE1234F')
        .attach('document', PDF, { filename: 'pan.pdf', contentType: 'application/pdf' });
      expect(submitted.status).toBe(200);
      const submittedBody = dataOf<{ profile: { verification_status: string; verification_document_last4: string | null } }>(submitted);
      expect(submittedBody.profile).toMatchObject({
        verification_status: 'pending',
        verification_document_last4: '234F',
      });

      const queue = await get(`${API}/admin/verifications`, admin.token);
      expect(queue.status).toBe(200);
      const queued = dataOf<VerificationBody[]>(queue).find((item) => item.user_id === outsider.id);
      expect(queued).toMatchObject({
        verification_status: 'pending',
        document_last4: '234F',
      });
      expect(typeof queued?.document_url).toBe('string');
      if (queued?.document_url) {
        const path = new URL(queued.document_url).pathname + new URL(queued.document_url).search;
        const doc = await get(path);
        expect(doc.status).toBe(200);
      }

      const review = await post(`${API}/admin/verifications/${outsider.id}/review`, admin.token, {
        decision: 'verified',
        note: 'PAN matched',
      });
      expect(review.status).toBe(200);
      expect(dataOf<VerificationBody>(review)).toMatchObject({
        verification_status: 'verified',
        review_note: 'PAN matched',
      });

      const resubmit = await request(server)
        .post(`${API}/profiles/me/verification`)
        .set('authorization', `Bearer ${outsider.token}`)
        .field('document_type', 'aadhaar')
        .attach('document', PDF, { filename: 'aadhaar.pdf', contentType: 'application/pdf' });
      expect(resubmit.status).toBe(400);
      expect(errorOf(resubmit).code).toBe('INVALID_STATE_TRANSITION');
    });

    it('suspends, blocks API access, reactivates and changes non-admin role with audit rows', async () => {
      const selfSuspend = await post(`${API}/admin/users/${admin.id}/suspend`, admin.token, {
        reason: 'Cannot self suspend',
      });
      expect(selfSuspend.status).toBe(403);

      const suspended = await post(`${API}/admin/users/${outsider.id}/suspend`, admin.token, {
        reason: 'Repeated policy violations',
      });
      expect(suspended.status).toBe(200);
      expect(dataOf<{ account_status: string }>(suspended).account_status).toBe('suspended');

      const blocked = await get(`${API}/profiles/me`, outsider.token);
      expect(blocked.status).toBe(403);
      expect(errorOf(blocked).code).toBe('ACCOUNT_SUSPENDED');

      const reactivated = await post(`${API}/admin/users/${outsider.id}/reactivate`, admin.token);
      expect(reactivated.status).toBe(200);

      const role = await post(`${API}/admin/users/${outsider.id}/role`, admin.token, { role: 'both' });
      expect(role.status).toBe(200);
      expect(dataOf<{ role: string }>(role).role).toBe('both');

      const logs = await get(`${API}/admin/audit-logs?action=user.suspended&resource_id=${outsider.id}`, admin.token);
      expect(logs.status).toBe(200);
      expect(dataOf<{ action: string; resource_id: string }[]>(logs).some((log) => log.resource_id === outsider.id)).toBe(true);
    });
  });

  describe('rent records', () => {
    let tenancy: TenancyFixture;

    beforeAll(async () => {
      const listing = await createListing(landlord.id);
      tenancy = await createTenancy({
        listing,
        tenantId: tenant.id,
        landlordId: landlord.id,
        status: 'active',
      });
    });

    it('creates a self-reported record with private receipt, disclaimer and signed URL; blocks outsiders', async () => {
      const created = await request(server)
        .post(`${API}/tenancies/${tenancy.id}/rent-records`)
        .set('authorization', `Bearer ${tenant.token}`)
        .field('amount_paise', '2500000')
        .field('rental_period_start', '2025-01-01')
        .field('rental_period_end', '2025-01-31')
        .field('payment_date', '2025-01-03')
        .field('payment_method', 'upi')
        .field('transaction_reference', 'UTR-PHASE7-1')
        .attach('receipt', PDF, { filename: 'receipt.pdf', contentType: 'application/pdf' });
      expect(created.status).toBe(201);
      const record = dataOf<RentRecordBody>(created);
      expect(record).toMatchObject({
        amount_paise: 2_500_000,
        acknowledgement_status: 'reported',
        reported_by: tenant.id,
        receipt_uploaded: true,
        disclaimer: RENT_RECORD_DISCLAIMER,
      });
      expect(record['verified']).toBeUndefined();
      expect(typeof record.receipt_url).toBe('string');
      if (record.receipt_url) {
        const path = new URL(record.receipt_url).pathname + new URL(record.receipt_url).search;
        const receipt = await get(path);
        expect(receipt.status).toBe(200);
      }
      const stored = await prisma.rentRecord.findUniqueOrThrow({ where: { id: record.id } });
      const storage = app.get(StorageService);
      const expiredUrl = await storage.signedUrl('rent-receipts', stored.receiptPath ?? '', -10);
      const expiredPath = new URL(expiredUrl).pathname + new URL(expiredUrl).search;
      const expired = await get(expiredPath);
      expect(expired.status).toBe(403);
      expect(errorOf(expired).code).toBe('FORBIDDEN');

      const outsiderRead = await get(`${API}/rent-records/${record.id}`, outsider.token);
      expect(outsiderRead.status).toBe(404);

      const reporterMaybe = dataOf<{ id: string }>(
        await request(server)
          .post(`${API}/tenancies/${tenancy.id}/rent-records`)
          .set('authorization', `Bearer ${tenant.token}`)
          .send({
            amount_paise: 2_500_000,
            rental_period_start: '2025-02-01',
            rental_period_end: '2025-02-28',
            payment_date: '2025-02-02',
            payment_method: 'cash',
          }),
      );
      const reporterAck = await post(`${API}/rent-records/${reporterMaybe.id}/acknowledge`, tenant.token);
      expect(reporterAck.status).toBe(403);
      const selfDispute = await post(`${API}/rent-records/${reporterMaybe.id}/dispute`, tenant.token, {
        note: 'Self dispute',
      });
      expect(selfDispute.status).toBe(403);
    });

    it('enforces acknowledge/dispute/correct state rules and replacement linkage', async () => {
      const created = await post(`${API}/tenancies/${tenancy.id}/rent-records`, tenant.token, {
        amount_paise: 2_500_000,
        rental_period_start: '2025-03-01',
        rental_period_end: '2025-03-31',
        payment_date: '2025-03-02',
        payment_method: 'bank_transfer',
      });
      expect(created.status).toBe(201);
      const record = dataOf<RentRecordBody>(created);
      const ack = await post(`${API}/rent-records/${record.id}/acknowledge`, landlord.token);
      expect(ack.status).toBe(200);
      expect(dataOf<RentRecordBody>(ack)).toMatchObject({
        acknowledgement_status: 'acknowledged',
        acknowledged_by: landlord.id,
      });
      const invalidDispute = await post(`${API}/rent-records/${record.id}/dispute`, landlord.token, {
        note: 'Late dispute',
      });
      expect(invalidDispute.status).toBe(400);
      expect(errorOf(invalidDispute).code).toBe('INVALID_STATE_TRANSITION');

      const second = dataOf<RentRecordBody>(
        await post(`${API}/tenancies/${tenancy.id}/rent-records`, tenant.token, {
          amount_paise: 2_500_000,
          rental_period_start: '2025-04-01',
          rental_period_end: '2025-04-30',
          payment_date: '2025-04-02',
          payment_method: 'cash',
        }),
      );
      const disputed = await post(`${API}/rent-records/${second.id}/dispute`, landlord.token, {
        note: 'Amount does not match bank statement',
      });
      expect(disputed.status).toBe(200);
      expect(dataOf<RentRecordBody>(disputed).acknowledgement_status).toBe('disputed');

      const missingNotes = await post(`${API}/rent-records/${second.id}/correct`, tenant.token, {
        amount_paise: 2_400_000,
        rental_period_start: '2025-04-01',
        rental_period_end: '2025-04-30',
        payment_date: '2025-04-02',
        payment_method: 'cash',
      });
      expect(missingNotes.status).toBe(400);

      const corrected = await post(`${API}/rent-records/${second.id}/correct`, tenant.token, {
        amount_paise: 2_400_000,
        rental_period_start: '2025-04-01',
        rental_period_end: '2025-04-30',
        payment_date: '2025-04-02',
        payment_method: 'cash',
        notes: 'Corrected rent amount',
      });
      expect(corrected.status).toBe(200);
      const replacement = dataOf<RentRecordBody>(corrected);
      expect(replacement.amount_paise).toBe(2_400_000);
      expect(replacement.acknowledgement_status).toBe('reported');
      expect(replacement.replaces_record_id).toBe(second.id);

      const original = await get(`${API}/rent-records/${second.id}`, tenant.token);
      expect(dataOf<RentRecordBody>(original).acknowledgement_status).toBe('cancelled');

      const outsiderCorrect = await post(`${API}/rent-records/${second.id}/correct`, outsider.token, {
        amount_paise: 1,
        rental_period_start: '2025-04-01',
        rental_period_end: '2025-04-30',
        payment_date: '2025-04-02',
        payment_method: 'cash',
        notes: 'Not mine',
      });
      expect(outsiderCorrect.status).toBe(404);
    });
  });

  describe('reviews, reports and disputed tenancies', () => {
    it('reviews only completed tenancies once per participant and lists public reviews', async () => {
      const listing = await createListing(landlord.id);
      const active = await createTenancy({
        listing,
        tenantId: tenant.id,
        landlordId: landlord.id,
        status: 'active',
      });
      const notCompleted = await post(`${API}/reviews`, tenant.token, {
        tenancy_id: active.id,
        rating: 4,
      });
      expect(notCompleted.status).toBe(422);
      expect(errorOf(notCompleted).code).toBe('BUSINESS_RULE_VIOLATION');

      const completedListing = await createListing(landlord.id);
      const completed = await createTenancy({
        listing: completedListing,
        tenantId: tenant.id,
        landlordId: landlord.id,
        status: 'completed',
        startDate: new Date(Date.UTC(2025, 0, 1)),
        endDate: new Date(Date.UTC(2025, 5, 30)),
      });
      const created = await post(`${API}/reviews`, tenant.token, {
        tenancy_id: completed.id,
        rating: 5,
        comment: 'Responsive and fair landlord',
      });
      expect(created.status).toBe(201);
      const review = dataOf<ReviewBody>(created);
      expect(review).toMatchObject({
        tenancy_id: completed.id,
        reviewee_id: landlord.id,
        rating: 5,
        tenancy_duration_months: 6,
      });
      expect(review.reviewer.display_name).toBe('Phase T.');
      const duplicate = await post(`${API}/reviews`, tenant.token, {
        tenancy_id: completed.id,
        rating: 4,
      });
      expect(duplicate.status).toBe(409);
      expect(errorOf(duplicate).code).toBe('DUPLICATE_REVIEW');

      const publicList = await get(`${API}/listings/${completedListing.id}/reviews`);
      expect(publicList.status).toBe(200);
      expect(dataOf<ReviewBody[]>(publicList).map((item) => item.id)).toContain(review.id);
    });

    it('reports targets, triages through under_review to resolved and audits admin access', async () => {
      const self = await post(`${API}/reports`, tenant.token, {
        reported_user_id: tenant.id,
        reason: 'spam',
        description: 'Reporting myself should not be allowed by API',
      });
      expect(self.status).toBe(422);
      expect(errorOf(self).code).toBe('SELF_REPORT');

      const created = await post(`${API}/reports`, tenant.token, {
        reported_user_id: landlord.id,
        reason: 'fraud',
        description: 'Suspicious listing behaviour during our conversation.',
      });
      expect(created.status).toBe(201);
      const report = dataOf<ReportBody>(created);
      expect(report.status).toBe('open');

      const mine = await get(`${API}/reports/me`, tenant.token);
      expect(mine.status).toBe(200);
      expect(dataOf<ReportBody[]>(mine).map((item) => item.id)).toContain(report.id);

      const directResolve = await patch(`${API}/admin/reports/${report.id}`, admin.token, {
        status: 'resolved',
      });
      expect(directResolve.status).toBe(400);
      expect(errorOf(directResolve).code).toBe('INVALID_STATE_TRANSITION');

      const review = await patch(`${API}/admin/reports/${report.id}`, admin.token, {
        status: 'under_review',
      });
      expect(review.status).toBe(200);
      const resolved = await patch(`${API}/admin/reports/${report.id}`, admin.token, {
        status: 'resolved',
        resolution_note: 'Verified with both parties',
      });
      expect(resolved.status).toBe(200);
      expect(dataOf<ReportBody>(resolved)).toMatchObject({
        status: 'resolved',
        resolution_note: 'Verified with both parties',
      });
    });

    it('opens and resolves admin tenancy disputes with audits', async () => {
      const listing = await createListing(landlord.id);
      const tenancy = await createTenancy({
        listing,
        tenantId: tenant.id,
        landlordId: landlord.id,
        status: 'active',
      });
      const disputed = await post(`${API}/admin/tenancies/${tenancy.id}/dispute`, admin.token, {
        reason: 'Payment dispute under investigation',
      });
      expect(disputed.status).toBe(200);
      expect(dataOf<{ tenancy_status: string; dispute_reason: string | null }>(disputed)).toMatchObject({
        tenancy_status: 'disputed',
        dispute_reason: 'Payment dispute under investigation',
      });

      const again = await post(`${API}/admin/tenancies/${tenancy.id}/dispute`, admin.token, {
        reason: 'Duplicate dispute',
      });
      expect(again.status).toBe(400);

      const resolved = await post(`${API}/admin/tenancies/${tenancy.id}/resolve`, admin.token, {
        status: 'terminated',
        note: 'Closed after review',
      });
      expect(resolved.status).toBe(200);
      expect(dataOf<{ tenancy_status: string }>(resolved).tenancy_status).toBe('terminated');

      const row = await prisma.auditLog.findFirst({
        where: { action: 'tenancy.resolved', resourceId: tenancy.id },
      });
      expect(row).not.toBeNull();
      expect(dateOnly(new Date(row?.createdAt ?? 0))).toBe(dateOnly(new Date()));
    });
  });
});
