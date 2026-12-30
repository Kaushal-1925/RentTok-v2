import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type ListingStatus, type Notification } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { isTenancyConflictError } from '../applications/applications.service';
import type { AuthenticatedUser } from '../common/auth';
import { AppConfigService } from '../common/config/app-config.service';
import { formatDateOnly, startOfUtcDay } from '../common/date-only';
import { AppException, Paginated } from '../common/http';
import { normalizeOptionalText, parseRequiredDateOnly } from '../common/input';
import {
  LISTING_SUMMARY_SELECT,
  toExactAddress,
  toListingSummary,
  toUserCard,
} from '../common/interactions';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { StorageService } from '../storage';
import {
  AGREEMENT_DOCUMENT_BUCKET,
  AGREEMENT_SIGNED_URL_TTL_SECONDS,
  MAX_AGREEMENT_BYTES,
  agreementDocumentPath,
  isPdf,
} from './agreement-validation';
import type {
  AdminResolveTenancyDto,
  AdminTenanciesQueryDto,
  ContactDto,
  RentRecordSummaryDto,
  TenanciesQueryDto,
  TenancyDetailDto,
  TenancyDto,
  UpdateTenancyDto,
} from './dto/tenancies.dto';
import {
  assertTenancyAction,
  confirmationExpiryCutoff,
  invalidTenancyTransition,
  isTenancyActivationComplete,
  resolveCompletedEndDate,
  tenancyRoleFor,
  type TenancyParticipantRole,
} from './tenancy-state';

const tenancyCursorSchema = z.object({ i: z.string().uuid() });
const MAX_TERMS_BYTES = 10_000;

const PARTY_SELECT = {
  id: true,
  email: true,
  phone: true,
  profile: {
    select: { fullName: true, avatarUrl: true, verificationStatus: true, createdAt: true },
  },
} satisfies Prisma.UserSelect;

const TENANCY_LIST_INCLUDE = {
  listing: { select: LISTING_SUMMARY_SELECT },
  unit: { select: { id: true, label: true, unitType: true } },
} satisfies Prisma.TenancyInclude;

type TenancyListRecord = Prisma.TenancyGetPayload<{ include: typeof TENANCY_LIST_INCLUDE }>;

const TENANCY_DETAIL_INCLUDE = {
  listing: { select: LISTING_SUMMARY_SELECT },
  unit: { select: { id: true, label: true, unitType: true } },
  tenant: { select: PARTY_SELECT },
  landlord: { select: PARTY_SELECT },
} satisfies Prisma.TenancyInclude;

type TenancyDetailRecord = Prisma.TenancyGetPayload<{ include: typeof TENANCY_DETAIL_INCLUDE }>;

interface LockedRow {
  id: string;
}

interface TenancySnapshot {
  id: string;
  unitId: string;
  tenantId: string;
  landlordId: string;
}

interface ListingStatusChange {
  from: ListingStatus;
  to: ListingStatus;
}

interface TenancyUpdateOutcome {
  changed: boolean;
  tenancy: TenancyDetailRecord;
  notifications: Notification[];
}

interface ConfirmTermsOutcome {
  tenancy: TenancyDetailRecord;
  notifications: Notification[];
  previousAgreementPath: string | null;
}

function toTermsRecord(terms: Prisma.JsonValue | null): Record<string, unknown> | null {
  if (terms !== null && typeof terms === 'object' && !Array.isArray(terms)) {
    return { ...terms };
  }
  return null;
}

function toTenancyDto(storage: StorageService, tenancy: TenancyListRecord): TenancyDto {
  return {
    id: tenancy.id,
    listing_id: tenancy.listingId,
    listing: toListingSummary(storage, tenancy.listing),
    unit_id: tenancy.unitId,
    unit_label: tenancy.unit.label,
    tenant_id: tenancy.tenantId,
    landlord_id: tenancy.landlordId,
    application_id: tenancy.applicationId,
    start_date: formatDateOnly(tenancy.startDate),
    end_date: tenancy.endDate ? formatDateOnly(tenancy.endDate) : null,
    monthly_rent_paise: Number(tenancy.monthlyRentPaise),
    security_deposit_paise: Number(tenancy.securityDepositPaise),
    maintenance_charge_paise: Number(tenancy.maintenanceChargePaise),
    maintenance_frequency: tenancy.maintenanceFrequency,
    terms: toTermsRecord(tenancy.terms),
    agreement_status: tenancy.agreementStatus,
    tenancy_status: tenancy.tenancyStatus,
    tenant_confirmed_at: tenancy.tenantConfirmedAt ? tenancy.tenantConfirmedAt.toISOString() : null,
    landlord_confirmed_at: tenancy.landlordConfirmedAt ? tenancy.landlordConfirmedAt.toISOString() : null,
    activated_at: tenancy.activatedAt ? tenancy.activatedAt.toISOString() : null,
    terminated_at: tenancy.terminatedAt ? tenancy.terminatedAt.toISOString() : null,
    termination_reason: tenancy.terminationReason,
    disputed_at: tenancy.disputedAt ? tenancy.disputedAt.toISOString() : null,
    dispute_reason: tenancy.disputeReason,
    created_at: tenancy.createdAt.toISOString(),
    updated_at: tenancy.updatedAt.toISOString(),
  };
}

function toContact(party: { phone: string | null; email: string }): ContactDto {
  return { phone: party.phone, email: party.email };
}

function toTenancyDetailDto(
  storage: StorageService,
  tenancy: TenancyDetailRecord,
  viewerId: string,
  agreementUrl: string | null,
  rentRecordSummary: RentRecordSummaryDto,
): TenancyDetailDto {
  const tenant = toUserCard(tenancy.tenant);
  const landlord = toUserCard(tenancy.landlord);
  const tenantContact = toContact(tenancy.tenant);
  const landlordContact = toContact(tenancy.landlord);
  const viewerRole = tenancyRoleFor(tenancy, viewerId);
  const counterpart = viewerRole === 'tenant' ? landlord : viewerRole === 'landlord' ? tenant : null;
  const counterpartContact =
    viewerRole === 'tenant' ? landlordContact : viewerRole === 'landlord' ? tenantContact : null;
  return {
    ...toTenancyDto(storage, tenancy),
    exact_address: toExactAddress(tenancy.listing),
    unit: { id: tenancy.unit.id, label: tenancy.unit.label, unit_type: tenancy.unit.unitType },
    tenant,
    landlord,
    counterpart,
    tenant_contact: tenantContact,
    landlord_contact: landlordContact,
    counterpart_contact: counterpartContact,
    agreement_document_url: agreementUrl,
    rent_record_summary: rentRecordSummary,
  };
}

function tenancyConflictError(field: string): AppException {
  return AppException.conflict(
    'The unit already has an overlapping tenancy for the selected period',
    'TENANCY_CONFLICT',
    [{ field, code: 'tenancy_conflict', issue: 'Choose different dates or another unit' }],
  );
}

@Injectable()
export class TenanciesService {
  private readonly logger = new Logger(TenanciesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {}

  async list(user: AuthenticatedUser, query: TenanciesQueryDto): Promise<Paginated<TenancyDto>> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, tenancyCursorSchema) : null;
    const participantFilter: Prisma.TenancyWhereInput =
      query.role === 'tenant'
        ? { tenantId: user.userId }
        : query.role === 'landlord'
          ? { landlordId: user.userId }
          : { OR: [{ tenantId: user.userId }, { landlordId: user.userId }] };
    if (cursor !== null) {
      const owned = await this.prisma.tenancy.findFirst({
        where: { AND: [{ id: cursor.i }, participantFilter] },
        select: { id: true },
      });
      if (!owned) {
        throw invalidCursorException();
      }
    }
    const filters: Prisma.TenancyWhereInput[] = [participantFilter];
    if (query.status !== undefined) {
      filters.push({ tenancyStatus: query.status });
    }
    const rows = await this.prisma.tenancy.findMany({
      where: { AND: filters },
      include: TENANCY_LIST_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map((row) => toTenancyDto(this.storage, row)),
      nextCursor,
      { limit },
    );
  }

  async getOne(user: AuthenticatedUser, id: string): Promise<TenancyDetailDto> {
    const tenancy = await this.prisma.tenancy.findUnique({
      where: { id },
      include: TENANCY_DETAIL_INCLUDE,
    });
    if (!tenancy) {
      throw AppException.notFound('Tenancy not found');
    }
    if (tenancyRoleFor(tenancy, user.userId) === null && !(await this.isAdmin(user.userId))) {
      throw AppException.notFound('Tenancy not found');
    }
    return this.toDetail(tenancy, user.userId);
  }

  async update(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateTenancyDto,
    requestId?: string,
  ): Promise<TenancyDetailDto> {
    await this.requireParticipant(id, user.userId);

    const fieldsProvided =
      dto.start_date !== undefined ||
      dto.end_date !== undefined ||
      dto.monthly_rent_paise !== undefined ||
      dto.security_deposit_paise !== undefined ||
      dto.maintenance_charge_paise !== undefined ||
      dto.maintenance_frequency !== undefined ||
      dto.terms !== undefined;
    if (!fieldsProvided) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        {
          field: 'body',
          code: 'empty',
          issue:
            'Provide at least one of start_date, end_date, monthly_rent_paise, security_deposit_paise, maintenance_charge_paise, maintenance_frequency, terms',
        },
      ]);
    }
    if (dto.terms !== undefined && Buffer.byteLength(JSON.stringify(dto.terms), 'utf8') > MAX_TERMS_BYTES) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'terms', code: 'max_size', issue: 'terms must be at most 10 KB' },
      ]);
    }

    const outcome = await this.withLockedTenancy(id, user.userId, async (tx, current, role) => {
      if (current.tenancyStatus === 'pending_agreement') {
        return this.updatePendingTenancy(tx, current, role, dto, user.userId, requestId);
      }
      if (current.tenancyStatus === 'active') {
        return this.extendActiveTenancy(tx, current, role, dto, user.userId, requestId);
      }
      throw invalidTenancyTransition(current.tenancyStatus, 'update');
    });

    const detail = await this.toDetail(outcome.tenancy, user.userId);
    if (outcome.changed) {
      this.realtime.tenancyUpdated(toTenancyDto(this.storage, outcome.tenancy), [
        outcome.tenancy.tenantId,
        outcome.tenancy.landlordId,
      ]);
      for (const notification of outcome.notifications) {
        this.notifications.deliver(notification);
      }
    }
    return detail;
  }

  async confirmTerms(
    user: AuthenticatedUser,
    id: string,
    file: { buffer?: Buffer } | undefined,
    requestId?: string,
  ): Promise<TenancyDetailDto> {
    const { snapshot } = await this.requireParticipant(id, user.userId);
    let fileBuffer: Buffer | null = null;
    if (file !== undefined) {
      if (!Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
        throw AppException.badRequest('A PDF agreement file is required', 'VALIDATION_ERROR', [
          { field: 'agreement', code: 'required', issue: 'Attach a PDF file in the "agreement" field' },
        ]);
      }
      if (file.buffer.length > MAX_AGREEMENT_BYTES) {
        throw new AppException('PAYLOAD_TOO_LARGE', 'Uploaded file is too large', 413, [
          { field: 'agreement', code: 'file_too_large', issue: 'Agreement PDF must be at most 15 MB' },
        ]);
      }
      if (!isPdf(file.buffer)) {
        throw new AppException('UNSUPPORTED_MEDIA_TYPE', 'Only PDF agreement documents are supported', 415);
      }
      fileBuffer = file.buffer;
    }

    let writtenPath: string | null = null;
    let outcome: ConfirmTermsOutcome;
    try {
      outcome = await this.prisma.$transaction(
        async (tx) => {
          await this.lockUnitAndTenancy(tx, snapshot.unitId, id);
          const current = await tx.tenancy.findUnique({
            where: { id },
            include: TENANCY_DETAIL_INCLUDE,
          });
          if (!current) {
            throw AppException.notFound('Tenancy not found');
          }
          const role = tenancyRoleFor(current, user.userId);
          if (role === null) {
            throw AppException.notFound('Tenancy not found');
          }
          assertTenancyAction(current.tenancyStatus, 'confirm_terms', role);

          const now = new Date();
          const callerConfirmedAt =
            role === 'tenant' ? current.tenantConfirmedAt : current.landlordConfirmedAt;
          const otherConfirmed =
            role === 'tenant' ? current.landlordConfirmedAt !== null : current.tenantConfirmedAt !== null;
          const willActivate = isTenancyActivationComplete(true, otherConfirmed);

          let newAgreementPath: string | null = null;
          if (fileBuffer !== null) {
            newAgreementPath = agreementDocumentPath(current.id, randomUUID());
            await this.storage.putObject({
              bucket: AGREEMENT_DOCUMENT_BUCKET,
              path: newAgreementPath,
              body: fileBuffer,
              contentType: 'application/pdf',
              cacheControl: 'private, max-age=0, no-store',
            });
            writtenPath = newAgreementPath;
          }

          const data: Prisma.TenancyUpdateInput =
            role === 'tenant' ? { tenantConfirmedAt: now } : { landlordConfirmedAt: now };
          if (newAgreementPath !== null) {
            data.agreementDocumentPath = newAgreementPath;
            data.agreementStatus = 'uploaded';
          }
          if (willActivate) {
            data.tenancyStatus = 'active';
            data.activatedAt = now;
            if (newAgreementPath !== null || current.agreementDocumentPath !== null) {
              data.agreementStatus = 'signed';
            }
          }

          let updated: TenancyDetailRecord;
          try {
            updated = await tx.tenancy.update({
              where: { id },
              data,
              include: TENANCY_DETAIL_INCLUDE,
            });
          } catch (error) {
            if (isTenancyConflictError(error)) {
              throw tenancyConflictError('start_date');
            }
            throw error;
          }

          let listingStatusChange: ListingStatusChange | null = null;
          if (willActivate) {
            listingStatusChange = await this.markListingRentedIfUnavailable(
              tx,
              updated.listingId,
              startOfUtcDay(now),
            );
          }

          const notifications: Notification[] = [];
          if (willActivate) {
            for (const recipientId of [updated.tenantId, updated.landlordId]) {
              const notification = await this.notifications.create(
                {
                  userId: recipientId,
                  type: 'tenancy_updated',
                  title: 'Tenancy activated',
                  body: `${updated.listing.title}: both parties confirmed the terms`,
                  payload: {
                    tenancy_id: updated.id,
                    listing_id: updated.listingId,
                    application_id: updated.applicationId,
                    unit_id: updated.unitId,
                    status: updated.tenancyStatus,
                    agreement_status: updated.agreementStatus,
                  },
                },
                tx,
              );
              if (notification !== null) {
                notifications.push(notification);
              }
            }
          } else if (callerConfirmedAt === null) {
            const counterpartId = role === 'tenant' ? updated.landlordId : updated.tenantId;
            const notification = await this.notifications.create(
              {
                userId: counterpartId,
                type: 'tenancy_updated',
                title: 'Tenancy terms confirmed',
                body: `${updated.listing.title}: the ${role} confirmed the terms`,
                payload: {
                  tenancy_id: updated.id,
                  listing_id: updated.listingId,
                  application_id: updated.applicationId,
                  unit_id: updated.unitId,
                  status: updated.tenancyStatus,
                  confirmed_by: role,
                  agreement_status: updated.agreementStatus,
                },
              },
              tx,
            );
            if (notification !== null) {
              notifications.push(notification);
            }
          }

          if (newAgreementPath !== null) {
            await this.audit.record(
              {
                actorId: user.userId,
                action: 'tenancy.agreement_uploaded',
                resourceType: 'tenancy',
                resourceId: updated.id,
                metadata: {
                  listing_id: updated.listingId,
                  application_id: updated.applicationId,
                  actor_role: role,
                  agreement_status: updated.agreementStatus,
                },
                requestId,
              },
              tx,
            );
          }
          await this.audit.record(
            {
              actorId: user.userId,
              action: 'tenancy.terms_confirmed',
              resourceType: 'tenancy',
              resourceId: updated.id,
              metadata: {
                listing_id: updated.listingId,
                application_id: updated.applicationId,
                actor_role: role,
                tenant_confirmed: updated.tenantConfirmedAt !== null,
                landlord_confirmed: updated.landlordConfirmedAt !== null,
                agreement_uploaded: newAgreementPath !== null,
                agreement_status: updated.agreementStatus,
              },
              requestId,
            },
            tx,
          );
          if (willActivate) {
            await this.audit.record(
              {
                actorId: user.userId,
                action: 'tenancy.activated',
                resourceType: 'tenancy',
                resourceId: updated.id,
                metadata: {
                  listing_id: updated.listingId,
                  unit_id: updated.unitId,
                  application_id: updated.applicationId,
                  actor_role: role,
                  status: updated.tenancyStatus,
                  agreement_status: updated.agreementStatus,
                  listing_status_change: listingStatusChange,
                  activated_at: now.toISOString(),
                },
                requestId,
              },
              tx,
            );
          }

          const previousAgreementPath =
            newAgreementPath !== null && current.agreementDocumentPath !== null
              ? current.agreementDocumentPath
              : null;
          return { tenancy: updated, notifications, previousAgreementPath };
        },
        { maxWait: 10_000, timeout: 20_000 },
      );
    } catch (error) {
      if (writtenPath !== null) {
        await this.storage.deleteObject(AGREEMENT_DOCUMENT_BUCKET, writtenPath).catch(() => undefined);
      }
      throw error;
    }

    if (outcome.previousAgreementPath !== null) {
      await this.storage
        .deleteObject(AGREEMENT_DOCUMENT_BUCKET, outcome.previousAgreementPath)
        .catch((error: unknown) => {
          this.logger.warn(
            `Could not delete replaced agreement document: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
    }

    const detail = await this.toDetail(outcome.tenancy, user.userId);
    this.realtime.tenancyUpdated(toTenancyDto(this.storage, outcome.tenancy), [
      outcome.tenancy.tenantId,
      outcome.tenancy.landlordId,
    ]);
    for (const notification of outcome.notifications) {
      this.notifications.deliver(notification);
    }
    return detail;
  }

  async terminate(
    user: AuthenticatedUser,
    id: string,
    reasonInput: string,
    requestId?: string,
  ): Promise<TenancyDetailDto> {
    const reason = normalizeOptionalText(reasonInput) ?? '';
    const outcome = await this.withLockedTenancy(id, user.userId, async (tx, current, role) => {
      assertTenancyAction(current.tenancyStatus, 'terminate', role);
      const now = new Date();
      const previousStatus = current.tenancyStatus;
      const updated = await tx.tenancy.update({
        where: { id },
        data: {
          tenancyStatus: 'terminated',
          terminatedAt: now,
          terminationReason: reason,
        },
        include: TENANCY_DETAIL_INCLUDE,
      });
      const listingStatusChange = await this.releaseListingIfAvailable(
        tx,
        updated.listingId,
        startOfUtcDay(now),
      );
      const notifications: Notification[] = [];
      const cancelled = previousStatus === 'pending_agreement';
      for (const recipientId of [updated.tenantId, updated.landlordId]) {
        const notification = await this.notifications.create(
          {
            userId: recipientId,
            type: 'tenancy_updated',
            title: cancelled ? 'Tenancy cancelled' : 'Tenancy terminated',
            body: `${updated.listing.title}: ${
              cancelled ? 'the pending tenancy was cancelled' : 'the tenancy was terminated'
            }`,
            payload: {
              tenancy_id: updated.id,
              listing_id: updated.listingId,
              application_id: updated.applicationId,
              unit_id: updated.unitId,
              status: updated.tenancyStatus,
              previous_status: previousStatus,
              reason,
              actor_role: role,
            },
          },
          tx,
        );
        if (notification !== null) {
          notifications.push(notification);
        }
      }
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'tenancy.terminated',
          resourceType: 'tenancy',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            unit_id: updated.unitId,
            application_id: updated.applicationId,
            actor_role: role,
            previous_status: previousStatus,
            status: updated.tenancyStatus,
            reason,
            listing_status_change: listingStatusChange,
          },
          requestId,
        },
        tx,
      );
      return { tenancy: updated, notifications };
    });

    const detail = await this.toDetail(outcome.tenancy, user.userId);
    this.realtime.tenancyUpdated(toTenancyDto(this.storage, outcome.tenancy), [
      outcome.tenancy.tenantId,
      outcome.tenancy.landlordId,
    ]);
    for (const notification of outcome.notifications) {
      this.notifications.deliver(notification);
    }
    return detail;
  }

  async complete(
    user: AuthenticatedUser,
    id: string,
    requestId?: string,
  ): Promise<TenancyDetailDto> {
    const outcome = await this.withLockedTenancy(id, user.userId, async (tx, current, role) => {
      assertTenancyAction(current.tenancyStatus, 'complete', role);
      const now = new Date();
      const completedEndDate = resolveCompletedEndDate(current.endDate, now);
      const updated = await tx.tenancy.update({
        where: { id },
        data: {
          tenancyStatus: 'completed',
          endDate: completedEndDate,
        },
        include: TENANCY_DETAIL_INCLUDE,
      });
      const listingStatusChange = await this.releaseListingIfAvailable(
        tx,
        updated.listingId,
        startOfUtcDay(now),
      );
      const notifications: Notification[] = [];
      for (const recipientId of [updated.tenantId, updated.landlordId]) {
        const notification = await this.notifications.create(
          {
            userId: recipientId,
            type: 'tenancy_updated',
            title: 'Tenancy completed',
            body: `${updated.listing.title}: the tenancy was marked completed`,
            payload: {
              tenancy_id: updated.id,
              listing_id: updated.listingId,
              application_id: updated.applicationId,
              unit_id: updated.unitId,
              status: updated.tenancyStatus,
              end_date: formatDateOnly(completedEndDate),
              actor_role: role,
            },
          },
          tx,
        );
        if (notification !== null) {
          notifications.push(notification);
        }
      }
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'tenancy.completed',
          resourceType: 'tenancy',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            unit_id: updated.unitId,
            application_id: updated.applicationId,
            actor_role: role,
            previous_status: current.tenancyStatus,
            status: updated.tenancyStatus,
            previous_end_date: current.endDate ? formatDateOnly(current.endDate) : null,
            end_date: formatDateOnly(completedEndDate),
            listing_status_change: listingStatusChange,
          },
          requestId,
        },
        tx,
      );
      return { tenancy: updated, notifications };
    });

    const detail = await this.toDetail(outcome.tenancy, user.userId);
    this.realtime.tenancyUpdated(toTenancyDto(this.storage, outcome.tenancy), [
      outcome.tenancy.tenantId,
      outcome.tenancy.landlordId,
    ]);
    for (const notification of outcome.notifications) {
      this.notifications.deliver(notification);
    }
    return detail;
  }

  async adminList(user: AuthenticatedUser, query: AdminTenanciesQueryDto): Promise<Paginated<TenancyDto>> {
    await this.assertAdmin(user.userId);
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, tenancyCursorSchema) : null;
    if (cursor !== null) {
      const exists = await this.prisma.tenancy.findUnique({
        where: { id: cursor.i },
        select: { id: true },
      });
      if (!exists) {
        throw invalidCursorException();
      }
    }
    const rows = await this.prisma.tenancy.findMany({
      where: query.status !== undefined ? { tenancyStatus: query.status } : {},
      include: TENANCY_LIST_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map((row) => toTenancyDto(this.storage, row)),
      nextCursor,
      { limit },
    );
  }

  async adminDispute(
    user: AuthenticatedUser,
    id: string,
    reasonInput: string,
    requestId?: string,
  ): Promise<TenancyDetailDto> {
    await this.assertAdmin(user.userId);
    const reason = reasonInput.trim();
    const outcome = await this.withAdminLockedTenancy(id, async (tx, current) => {
      if (current.tenancyStatus !== 'active' && current.tenancyStatus !== 'completed') {
        throw invalidTenancyTransition(current.tenancyStatus, 'dispute');
      }
      const now = new Date();
      const previousStatus = current.tenancyStatus;
      const updated = await tx.tenancy.update({
        where: { id },
        data: {
          tenancyStatus: 'disputed',
          disputedAt: now,
          disputeReason: reason,
        },
        include: TENANCY_DETAIL_INCLUDE,
      });
      const notifications: Notification[] = [];
      for (const recipientId of [updated.tenantId, updated.landlordId]) {
        const notification = await this.notifications.create(
          {
            userId: recipientId,
            type: 'tenancy_updated',
            title: 'Tenancy disputed',
            body: `${updated.listing.title}: an administrator opened a dispute on this tenancy`,
            payload: {
              tenancy_id: updated.id,
              listing_id: updated.listingId,
              application_id: updated.applicationId,
              unit_id: updated.unitId,
              status: updated.tenancyStatus,
              previous_status: previousStatus,
              reason,
            },
          },
          tx,
        );
        if (notification !== null) {
          notifications.push(notification);
        }
      }
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'tenancy.disputed',
          resourceType: 'tenancy',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            unit_id: updated.unitId,
            application_id: updated.applicationId,
            previous_status: previousStatus,
            status: updated.tenancyStatus,
            reason,
          },
          requestId,
        },
        tx,
      );
      return { tenancy: updated, notifications };
    });

    const detail = await this.toDetail(outcome.tenancy, user.userId);
    this.realtime.tenancyUpdated(toTenancyDto(this.storage, outcome.tenancy), [
      outcome.tenancy.tenantId,
      outcome.tenancy.landlordId,
    ]);
    for (const notification of outcome.notifications) {
      this.notifications.deliver(notification);
    }
    return detail;
  }

  async adminResolve(
    user: AuthenticatedUser,
    id: string,
    dto: AdminResolveTenancyDto,
    requestId?: string,
  ): Promise<TenancyDetailDto> {
    await this.assertAdmin(user.userId);
    const note = normalizeOptionalText(dto.note);
    const outcome = await this.withAdminLockedTenancy(id, async (tx, current) => {
      if (current.tenancyStatus !== 'disputed') {
        throw invalidTenancyTransition(current.tenancyStatus, 'resolve');
      }
      const now = new Date();
      const today = startOfUtcDay(now);
      let listingStatusChange: ListingStatusChange | null = null;
      let updated: TenancyDetailRecord;

      if (dto.status === 'active') {
        const conflict = await tx.tenancy.findFirst({
          where: {
            unitId: current.unitId,
            id: { not: current.id },
            tenancyStatus: { in: ['pending_agreement', 'active'] },
            ...(current.endDate !== null ? { startDate: { lte: current.endDate } } : {}),
            OR: [{ endDate: null }, { endDate: { gte: current.startDate } }],
          },
          select: { id: true },
        });
        if (conflict) {
          throw tenancyConflictError('start_date');
        }
        updated = await tx.tenancy.update({
          where: { id },
          data: { tenancyStatus: 'active' },
          include: TENANCY_DETAIL_INCLUDE,
        });
        listingStatusChange = await this.markListingRentedIfUnavailable(tx, updated.listingId, today);
      } else if (dto.status === 'completed') {
        const completedEndDate = resolveCompletedEndDate(current.endDate, now);
        updated = await tx.tenancy.update({
          where: { id },
          data: {
            tenancyStatus: 'completed',
            endDate: completedEndDate,
          },
          include: TENANCY_DETAIL_INCLUDE,
        });
        listingStatusChange = await this.releaseListingIfAvailable(tx, updated.listingId, today);
      } else {
        updated = await tx.tenancy.update({
          where: { id },
          data: {
            tenancyStatus: 'terminated',
            terminatedAt: now,
            ...(note !== null ? { terminationReason: note } : {}),
          },
          include: TENANCY_DETAIL_INCLUDE,
        });
        listingStatusChange = await this.releaseListingIfAvailable(tx, updated.listingId, today);
      }

      const notifications: Notification[] = [];
      const title =
        dto.status === 'active'
          ? 'Dispute resolved'
          : dto.status === 'completed'
            ? 'Tenancy completed'
            : 'Tenancy terminated';
      for (const recipientId of [updated.tenantId, updated.landlordId]) {
        const notification = await this.notifications.create(
          {
            userId: recipientId,
            type: 'tenancy_updated',
            title,
            body: `${updated.listing.title}: the tenancy dispute was resolved (status: ${updated.tenancyStatus})`,
            payload: {
              tenancy_id: updated.id,
              listing_id: updated.listingId,
              application_id: updated.applicationId,
              unit_id: updated.unitId,
              status: updated.tenancyStatus,
              previous_status: 'disputed',
              ...(note !== null ? { note } : {}),
            },
          },
          tx,
        );
        if (notification !== null) {
          notifications.push(notification);
        }
      }
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'tenancy.resolved',
          resourceType: 'tenancy',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            unit_id: updated.unitId,
            application_id: updated.applicationId,
            previous_status: 'disputed',
            status: updated.tenancyStatus,
            dispute_reason: current.disputeReason,
            disputed_at: current.disputedAt ? current.disputedAt.toISOString() : null,
            ...(note !== null ? { note } : {}),
            listing_status_change: listingStatusChange,
          },
          requestId,
        },
        tx,
      );
      return { tenancy: updated, notifications };
    });

    const detail = await this.toDetail(outcome.tenancy, user.userId);
    this.realtime.tenancyUpdated(toTenancyDto(this.storage, outcome.tenancy), [
      outcome.tenancy.tenantId,
      outcome.tenancy.landlordId,
    ]);
    for (const notification of outcome.notifications) {
      this.notifications.deliver(notification);
    }
    return detail;
  }

  async expireUnconfirmedTenancies(now: Date = new Date()): Promise<number> {
    const ttlDays = this.config.tenancyConfirmationTtlDays;
    const cutoff = confirmationExpiryCutoff(now, ttlDays);
    const today = startOfUtcDay(now);
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        const stale = await tx.tenancy.findMany({
          where: {
            tenancyStatus: 'pending_agreement',
            createdAt: { lte: cutoff },
            OR: [{ tenantConfirmedAt: null }, { landlordConfirmedAt: null }],
          },
          include: TENANCY_LIST_INCLUDE,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });

        let expiredCount = 0;
        const events: {
          tenancy: TenancyDto;
          participantIds: string[];
          notifications: Notification[];
        }[] = [];
        for (const row of stale) {
          const updated = await tx.tenancy.updateMany({
            where: { id: row.id, tenancyStatus: 'pending_agreement' },
            data: {
              tenancyStatus: 'terminated',
              terminatedAt: now,
              terminationReason: 'confirmation_expired',
            },
          });
          if (updated.count !== 1) {
            continue;
          }
          expiredCount += 1;
          const listingStatusChange = await this.releaseListingIfAvailable(tx, row.listingId, today);
          const notifications: Notification[] = [];
          for (const recipientId of [row.tenantId, row.landlordId]) {
            const notification = await this.notifications.create(
              {
                userId: recipientId,
                type: 'tenancy_updated',
                title: 'Tenancy confirmation expired',
                body: `${row.listing.title}: the pending tenancy was cancelled because the terms were not confirmed in time`,
                payload: {
                  tenancy_id: row.id,
                  listing_id: row.listingId,
                  application_id: row.applicationId,
                  unit_id: row.unitId,
                  status: 'terminated',
                  previous_status: 'pending_agreement',
                  reason: 'confirmation_expired',
                },
              },
              tx,
            );
            if (notification !== null) {
              notifications.push(notification);
            }
          }
          await this.audit.record(
            {
              actorId: null,
              action: 'tenancy.expired',
              resourceType: 'tenancy',
              resourceId: row.id,
              metadata: {
                listing_id: row.listingId,
                unit_id: row.unitId,
                application_id: row.applicationId,
                previous_status: 'pending_agreement',
                status: 'terminated',
                reason: 'confirmation_expired',
                created_at: row.createdAt.toISOString(),
                cutoff: cutoff.toISOString(),
                listing_status_change: listingStatusChange,
              },
            },
            tx,
          );
          const updatedRow: TenancyListRecord = {
            ...row,
            tenancyStatus: 'terminated',
            terminatedAt: now,
            terminationReason: 'confirmation_expired',
            updatedAt: now,
          };
          events.push({
            tenancy: toTenancyDto(this.storage, updatedRow),
            participantIds: [row.tenantId, row.landlordId],
            notifications,
          });
        }
        return { expiredCount, events };
      },
      { maxWait: 10_000, timeout: 30_000 },
    );

    for (const event of outcome.events) {
      this.realtime.tenancyUpdated(event.tenancy, event.participantIds);
      for (const notification of event.notifications) {
        this.notifications.deliver(notification);
      }
    }
    return outcome.expiredCount;
  }

  private async updatePendingTenancy(
    tx: Prisma.TransactionClient,
    current: TenancyDetailRecord,
    role: TenancyParticipantRole,
    dto: UpdateTenancyDto,
    actorId: string,
    requestId?: string,
  ): Promise<TenancyUpdateOutcome> {
    const parsedStart =
      dto.start_date !== undefined ? parseRequiredDateOnly(dto.start_date, 'start_date') : null;
    const parsedEnd =
      dto.end_date === undefined
        ? undefined
        : dto.end_date === null
          ? null
          : parseRequiredDateOnly(dto.end_date, 'end_date');
    const nextStartDate = parsedStart ?? current.startDate;
    const nextEndDate = parsedEnd !== undefined ? parsedEnd : current.endDate;
    if (nextEndDate !== null && nextEndDate.getTime() <= nextStartDate.getTime()) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'end_date', code: 'invalid_date', issue: 'end_date must be after start_date' },
      ]);
    }

    const conflict = await tx.tenancy.findFirst({
      where: {
        unitId: current.unitId,
        id: { not: current.id },
        tenancyStatus: { in: ['pending_agreement', 'active'] },
        ...(nextEndDate !== null ? { startDate: { lte: nextEndDate } } : {}),
        OR: [{ endDate: null }, { endDate: { gte: nextStartDate } }],
      },
      select: { id: true },
    });
    if (conflict) {
      throw tenancyConflictError('start_date');
    }

    const data: Prisma.TenancyUpdateInput = {};
    const changedFields: string[] = [];
    const previous: Record<string, unknown> = {};
    const next: Record<string, unknown> = {};

    if (dto.start_date !== undefined && nextStartDate.getTime() !== current.startDate.getTime()) {
      data.startDate = nextStartDate;
      changedFields.push('start_date');
      previous['start_date'] = formatDateOnly(current.startDate);
      next['start_date'] = formatDateOnly(nextStartDate);
    }
    const currentEndTime = current.endDate ? current.endDate.getTime() : null;
    const nextEndTime = nextEndDate ? nextEndDate.getTime() : null;
    if (dto.end_date !== undefined && currentEndTime !== nextEndTime) {
      data.endDate = nextEndDate;
      changedFields.push('end_date');
      previous['end_date'] = current.endDate ? formatDateOnly(current.endDate) : null;
      next['end_date'] = nextEndDate ? formatDateOnly(nextEndDate) : null;
    }
    if (dto.monthly_rent_paise !== undefined && dto.monthly_rent_paise !== Number(current.monthlyRentPaise)) {
      data.monthlyRentPaise = BigInt(dto.monthly_rent_paise);
      changedFields.push('monthly_rent_paise');
      previous['monthly_rent_paise'] = Number(current.monthlyRentPaise);
      next['monthly_rent_paise'] = dto.monthly_rent_paise;
    }
    if (
      dto.security_deposit_paise !== undefined &&
      dto.security_deposit_paise !== Number(current.securityDepositPaise)
    ) {
      data.securityDepositPaise = BigInt(dto.security_deposit_paise);
      changedFields.push('security_deposit_paise');
      previous['security_deposit_paise'] = Number(current.securityDepositPaise);
      next['security_deposit_paise'] = dto.security_deposit_paise;
    }
    if (
      dto.maintenance_charge_paise !== undefined &&
      dto.maintenance_charge_paise !== Number(current.maintenanceChargePaise)
    ) {
      data.maintenanceChargePaise = BigInt(dto.maintenance_charge_paise);
      changedFields.push('maintenance_charge_paise');
      previous['maintenance_charge_paise'] = Number(current.maintenanceChargePaise);
      next['maintenance_charge_paise'] = dto.maintenance_charge_paise;
    }
    if (
      dto.maintenance_frequency !== undefined &&
      dto.maintenance_frequency !== current.maintenanceFrequency
    ) {
      data.maintenanceFrequency = dto.maintenance_frequency;
      changedFields.push('maintenance_frequency');
      previous['maintenance_frequency'] = current.maintenanceFrequency;
      next['maintenance_frequency'] = dto.maintenance_frequency;
    }
    if (dto.terms !== undefined && !isDeepStrictEqual(dto.terms, toTermsRecord(current.terms))) {
      data.terms = dto.terms as Prisma.InputJsonValue;
      changedFields.push('terms');
      previous['terms'] = toTermsRecord(current.terms);
      next['terms'] = dto.terms;
    }

    if (changedFields.length === 0) {
      return { changed: false, tenancy: current, notifications: [] };
    }

    data.tenantConfirmedAt = null;
    data.landlordConfirmedAt = null;

    let updated: TenancyDetailRecord;
    try {
      updated = await tx.tenancy.update({
        where: { id: current.id },
        data,
        include: TENANCY_DETAIL_INCLUDE,
      });
    } catch (error) {
      if (isTenancyConflictError(error)) {
        throw tenancyConflictError('start_date');
      }
      throw error;
    }

    const notifications: Notification[] = [];
    const counterpartId = role === 'tenant' ? updated.landlordId : updated.tenantId;
    const notification = await this.notifications.create(
      {
        userId: counterpartId,
        type: 'tenancy_updated',
        title: 'Tenancy terms updated',
        body: `${updated.listing.title}: the ${role} updated the tenancy terms`,
        payload: {
          tenancy_id: updated.id,
          listing_id: updated.listingId,
          application_id: updated.applicationId,
          unit_id: updated.unitId,
          status: updated.tenancyStatus,
          changed_fields: changedFields,
          confirmations_reset: true,
        },
      },
      tx,
    );
    if (notification !== null) {
      notifications.push(notification);
    }
    await this.audit.record(
      {
        actorId,
        action: 'tenancy.updated',
        resourceType: 'tenancy',
        resourceId: updated.id,
        metadata: {
          listing_id: updated.listingId,
          unit_id: updated.unitId,
          application_id: updated.applicationId,
          actor_role: role,
          previous_status: current.tenancyStatus,
          status: updated.tenancyStatus,
          changed_fields: changedFields,
          previous,
          new: next,
          confirmations_reset: true,
        },
        requestId,
      },
      tx,
    );
    return { changed: true, tenancy: updated, notifications };
  }

  private async extendActiveTenancy(
    tx: Prisma.TransactionClient,
    current: TenancyDetailRecord,
    role: TenancyParticipantRole,
    dto: UpdateTenancyDto,
    actorId: string,
    requestId?: string,
  ): Promise<TenancyUpdateOutcome> {
    const forbiddenFieldPresent =
      dto.start_date !== undefined ||
      dto.monthly_rent_paise !== undefined ||
      dto.security_deposit_paise !== undefined ||
      dto.maintenance_charge_paise !== undefined ||
      dto.maintenance_frequency !== undefined ||
      dto.terms !== undefined;
    if (forbiddenFieldPresent || dto.end_date === undefined) {
      throw new AppException(
        'INVALID_STATE_TRANSITION',
        'Only the end date can be extended after activation',
        400,
        [
          {
            field: 'tenancy_status',
            code: 'invalid_transition',
            issue: 'Other tenancy changes require terminating the tenancy and creating a new one',
          },
        ],
      );
    }
    if (dto.end_date === null) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'end_date', code: 'invalid', issue: 'end_date cannot be removed after activation' },
      ]);
    }
    const newEndDate = parseRequiredDateOnly(dto.end_date, 'end_date');
    if (current.endDate === null) {
      throw AppException.unprocessable('An open-ended tenancy cannot be extended', 'BUSINESS_RULE_VIOLATION', [
        { field: 'end_date', code: 'open_ended', issue: 'The tenancy has no end date to extend' },
      ]);
    }
    if (newEndDate.getTime() <= current.endDate.getTime()) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        {
          field: 'end_date',
          code: 'invalid_extension',
          issue: 'end_date must be later than the current end date',
        },
      ]);
    }

    const conflict = await tx.tenancy.findFirst({
      where: {
        unitId: current.unitId,
        id: { not: current.id },
        tenancyStatus: { in: ['pending_agreement', 'active'] },
        startDate: { lte: newEndDate },
        OR: [{ endDate: null }, { endDate: { gte: current.startDate } }],
      },
      select: { id: true },
    });
    if (conflict) {
      throw tenancyConflictError('end_date');
    }

    let updated: TenancyDetailRecord;
    try {
      updated = await tx.tenancy.update({
        where: { id: current.id },
        data: { endDate: newEndDate },
        include: TENANCY_DETAIL_INCLUDE,
      });
    } catch (error) {
      if (isTenancyConflictError(error)) {
        throw tenancyConflictError('end_date');
      }
      throw error;
    }

    const notifications: Notification[] = [];
    const counterpartId = role === 'tenant' ? updated.landlordId : updated.tenantId;
    const notification = await this.notifications.create(
      {
        userId: counterpartId,
        type: 'tenancy_updated',
        title: 'Tenancy end date extended',
        body: `${updated.listing.title}: the ${role} extended the tenancy end date to ${formatDateOnly(newEndDate)}`,
        payload: {
          tenancy_id: updated.id,
          listing_id: updated.listingId,
          application_id: updated.applicationId,
          unit_id: updated.unitId,
          status: updated.tenancyStatus,
          previous_end_date: formatDateOnly(current.endDate),
          end_date: formatDateOnly(newEndDate),
        },
      },
      tx,
    );
    if (notification !== null) {
      notifications.push(notification);
    }
    await this.audit.record(
      {
        actorId,
        action: 'tenancy.updated',
        resourceType: 'tenancy',
        resourceId: updated.id,
        metadata: {
          listing_id: updated.listingId,
          unit_id: updated.unitId,
          application_id: updated.applicationId,
          actor_role: role,
          previous_status: current.tenancyStatus,
          status: updated.tenancyStatus,
          changed_fields: ['end_date'],
          previous: { end_date: formatDateOnly(current.endDate) },
          new: { end_date: formatDateOnly(newEndDate) },
          confirmations_reset: false,
        },
        requestId,
      },
      tx,
    );
    return { changed: true, tenancy: updated, notifications };
  }

  private async requireParticipant(
    id: string,
    userId: string,
  ): Promise<{ snapshot: TenancySnapshot; role: TenancyParticipantRole }> {
    const row = await this.prisma.tenancy.findUnique({
      where: { id },
      select: { id: true, unitId: true, tenantId: true, landlordId: true },
    });
    if (!row) {
      throw AppException.notFound('Tenancy not found');
    }
    const role = tenancyRoleFor(row, userId);
    if (role === null) {
      throw AppException.notFound('Tenancy not found');
    }
    return { snapshot: row, role };
  }

  private async withLockedTenancy<T>(
    id: string,
    userId: string,
    handler: (
      tx: Prisma.TransactionClient,
      current: TenancyDetailRecord,
      role: TenancyParticipantRole,
    ) => Promise<T>,
  ): Promise<T> {
    const { snapshot } = await this.requireParticipant(id, userId);
    return this.prisma.$transaction(
      async (tx) => {
        await this.lockUnitAndTenancy(tx, snapshot.unitId, id);
        const current = await tx.tenancy.findUnique({
          where: { id },
          include: TENANCY_DETAIL_INCLUDE,
        });
        if (!current) {
          throw AppException.notFound('Tenancy not found');
        }
        const role = tenancyRoleFor(current, userId);
        if (role === null) {
          throw AppException.notFound('Tenancy not found');
        }
        return handler(tx, current, role);
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
  }

  private async withAdminLockedTenancy<T>(
    id: string,
    handler: (tx: Prisma.TransactionClient, current: TenancyDetailRecord) => Promise<T>,
  ): Promise<T> {
    const snapshot = await this.prisma.tenancy.findUnique({
      where: { id },
      select: { id: true, unitId: true },
    });
    if (!snapshot) {
      throw AppException.notFound('Tenancy not found');
    }
    return this.prisma.$transaction(
      async (tx) => {
        await this.lockUnitAndTenancy(tx, snapshot.unitId, id);
        const current = await tx.tenancy.findUnique({
          where: { id },
          include: TENANCY_DETAIL_INCLUDE,
        });
        if (!current) {
          throw AppException.notFound('Tenancy not found');
        }
        return handler(tx, current);
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
  }

  private async lockUnitAndTenancy(
    tx: Prisma.TransactionClient,
    unitId: string,
    tenancyId: string,
  ): Promise<void> {
    const unitRows = await tx.$queryRaw<LockedRow[]>(
      Prisma.sql`SELECT id FROM rentable_units WHERE id = ${unitId}::uuid FOR UPDATE`,
    );
    if (unitRows.length === 0) {
      throw AppException.notFound('Tenancy not found');
    }
    const tenancyRows = await tx.$queryRaw<LockedRow[]>(
      Prisma.sql`SELECT id FROM tenancies WHERE id = ${tenancyId}::uuid FOR UPDATE`,
    );
    if (tenancyRows.length === 0) {
      throw AppException.notFound('Tenancy not found');
    }
  }

  private async markListingRentedIfUnavailable(
    tx: Prisma.TransactionClient,
    listingId: string,
    today: Date,
  ): Promise<ListingStatusChange | null> {
    await tx.$queryRaw<LockedRow[]>(
      Prisma.sql`SELECT id FROM listings WHERE id = ${listingId}::uuid FOR UPDATE`,
    );
    const listing = await tx.listing.findUnique({ where: { id: listingId }, select: { status: true } });
    if (!listing || listing.status !== 'active') {
      return null;
    }
    const lockFilter = {
      tenancyStatus: { in: ['pending_agreement', 'active'] as ('pending_agreement' | 'active')[] },
      OR: [{ endDate: null }, { endDate: { gte: today } }],
    };
    const [activeUnits, freeUnits] = await Promise.all([
      tx.rentableUnit.count({ where: { listingId, isActive: true } }),
      tx.rentableUnit.count({
        where: {
          listingId,
          isActive: true,
          tenancies: { none: lockFilter },
        },
      }),
    ]);
    if (activeUnits === 0 || freeUnits > 0) {
      return null;
    }
    await tx.listing.update({ where: { id: listingId }, data: { status: 'rented' } });
    return { from: 'active', to: 'rented' };
  }

  private async releaseListingIfAvailable(
    tx: Prisma.TransactionClient,
    listingId: string,
    today: Date,
  ): Promise<ListingStatusChange | null> {
    await tx.$queryRaw<LockedRow[]>(
      Prisma.sql`SELECT id FROM listings WHERE id = ${listingId}::uuid FOR UPDATE`,
    );
    const listing = await tx.listing.findUnique({ where: { id: listingId }, select: { status: true } });
    if (!listing || listing.status !== 'rented') {
      return null;
    }
    const freeUnits = await tx.rentableUnit.count({
      where: {
        listingId,
        isActive: true,
        tenancies: {
          none: {
            tenancyStatus: { in: ['pending_agreement', 'active'] },
            OR: [{ endDate: null }, { endDate: { gte: today } }],
          },
        },
      },
    });
    if (freeUnits === 0) {
      return null;
    }
    await tx.listing.update({ where: { id: listingId }, data: { status: 'active' } });
    return { from: 'rented', to: 'active' };
  }

  private async toDetail(tenancy: TenancyDetailRecord, viewerId: string): Promise<TenancyDetailDto> {
    const agreementUrl = tenancy.agreementDocumentPath
      ? await this.storage.signedUrl(
          AGREEMENT_DOCUMENT_BUCKET,
          tenancy.agreementDocumentPath,
          AGREEMENT_SIGNED_URL_TTL_SECONDS,
        )
      : null;
    const rentRecordSummary = await this.loadRentRecordSummary(tenancy.id);
    return toTenancyDetailDto(this.storage, tenancy, viewerId, agreementUrl, rentRecordSummary);
  }

  private async loadRentRecordSummary(tenancyId: string): Promise<RentRecordSummaryDto> {
    const groups = await this.prisma.rentRecord.groupBy({
      by: ['acknowledgementStatus'],
      where: { tenancyId },
      _count: { _all: true },
      _sum: { amountPaise: true },
    });
    const byStatus = { reported: 0, acknowledged: 0, disputed: 0, cancelled: 0 };
    let totalCount = 0;
    let totalAmount = 0n;
    for (const group of groups) {
      const count = group._count._all;
      totalCount += count;
      totalAmount += group._sum.amountPaise ?? 0n;
      byStatus[group.acknowledgementStatus] = count;
    }
    return {
      total_count: totalCount,
      total_amount_paise: Number(totalAmount),
      by_status: byStatus,
    };
  }

  private async isAdmin(userId: string): Promise<boolean> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, accountStatus: true },
    });
    return row !== null && row.role === 'admin' && row.accountStatus === 'active';
  }

  private async assertAdmin(userId: string): Promise<void> {
    if (!(await this.isAdmin(userId))) {
      throw AppException.forbidden('Administrator access is required');
    }
  }
}
