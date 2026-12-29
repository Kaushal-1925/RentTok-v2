import { Injectable } from '@nestjs/common';
import { Prisma, type Notification, type Tenancy } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth';
import { AppConfigService } from '../common/config/app-config.service';
import { addDays, formatDateOnly, leaseEndDate, startOfUtcDay } from '../common/date-only';
import { AppException, Paginated } from '../common/http';
import { normalizeOptionalText, parseRequiredDateOnly } from '../common/input';
import {
  LISTING_SUMMARY_SELECT,
  USER_CARD_SELECT,
  toExactAddress,
  toListingSummary,
  toUserCard,
} from '../common/interactions';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { StorageService } from '../storage';
import { applicationRoleFor, assertApplicationAction, assertApplicationEditable } from './application-state';
import type {
  AcceptApplicationResponseDto,
  ApplicationDetailDto,
  ApplicationsQueryDto,
  ApplicationDto,
  CreateApplicationDto,
  RejectApplicationDto,
  TenancySummaryDto,
  UpdateApplicationDto,
} from './dto/applications.dto';

const applicationCursorSchema = z.object({ i: z.string().uuid() });

const APPLICATION_LIST_INCLUDE = {
  listing: { select: LISTING_SUMMARY_SELECT },
  unit: { select: { id: true, label: true } },
} satisfies Prisma.RentalApplicationInclude;

type ApplicationListRecord = Prisma.RentalApplicationGetPayload<{ include: typeof APPLICATION_LIST_INCLUDE }>;

const APPLICATION_DETAIL_INCLUDE = {
  listing: { select: LISTING_SUMMARY_SELECT },
  unit: { select: { id: true, label: true } },
  tenant: { select: USER_CARD_SELECT },
  landlord: { select: USER_CARD_SELECT },
} satisfies Prisma.RentalApplicationInclude;

type ApplicationDetailRecord = Prisma.RentalApplicationGetPayload<{ include: typeof APPLICATION_DETAIL_INCLUDE }>;

const ACCEPT_APPLICATION_INCLUDE = {
  listing: {
    select: {
      ...LISTING_SUMMARY_SELECT,
      securityDepositPaise: true,
      maintenanceChargePaise: true,
      maintenanceFrequency: true,
      houseRules: true,
      utilitiesIncluded: true,
      utilitiesNotes: true,
      minimumStayMonths: true,
      occupancyLimit: true,
      landlordId: true,
    },
  },
  unit: { select: { id: true, label: true, monthlyRentOverridePaise: true, isActive: true } },
  tenant: { select: USER_CARD_SELECT },
  landlord: { select: USER_CARD_SELECT },
} satisfies Prisma.RentalApplicationInclude;

type AcceptApplicationRecord = Prisma.RentalApplicationGetPayload<{ include: typeof ACCEPT_APPLICATION_INCLUDE }>;

interface LockedRow {
  id: string;
}

interface UnitOption {
  id: string;
  label: string;
}

type ApplicationRole = 'tenant' | 'landlord';

function toApplicationDto(storage: StorageService, application: ApplicationListRecord): ApplicationDto {
  return {
    id: application.id,
    listing_id: application.listingId,
    listing: toListingSummary(storage, application.listing),
    unit_id: application.unitId,
    unit_label: application.unit ? application.unit.label : null,
    tenant_id: application.tenantId,
    landlord_id: application.landlordId,
    proposed_move_in_date: formatDateOnly(application.proposedMoveInDate),
    proposed_duration_months: application.proposedDurationMonths,
    proposed_rent_paise: Number(application.proposedRentPaise),
    tenant_message: application.tenantMessage,
    application_status: application.applicationStatus,
    decision_note: application.decisionNote,
    decided_at: application.decidedAt ? application.decidedAt.toISOString() : null,
    expires_at: application.expiresAt ? application.expiresAt.toISOString() : null,
    created_at: application.createdAt.toISOString(),
    updated_at: application.updatedAt.toISOString(),
  };
}

function toApplicationDetailDto(
  storage: StorageService,
  application: ApplicationDetailRecord | AcceptApplicationRecord,
  viewerId: string,
): ApplicationDetailDto {
  const tenant = toUserCard(application.tenant);
  const landlord = toUserCard(application.landlord);
  return {
    ...toApplicationDto(storage, application),
    tenant,
    landlord,
    counterpart: application.tenantId === viewerId ? landlord : tenant,
    exact_address: application.applicationStatus === 'accepted' ? toExactAddress(application.listing) : null,
  };
}

function toTermsRecord(terms: Prisma.JsonValue | null): Record<string, unknown> | null {
  if (terms !== null && typeof terms === 'object' && !Array.isArray(terms)) {
    return { ...terms };
  }
  return null;
}

function toTenancySummaryDto(tenancy: Tenancy): TenancySummaryDto {
  return {
    id: tenancy.id,
    listing_id: tenancy.listingId,
    unit_id: tenancy.unitId,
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
    tenancy_status: tenancy.tenancyStatus,
    created_at: tenancy.createdAt.toISOString(),
    updated_at: tenancy.updatedAt.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Maps PostgreSQL exclusion/unique backstop violations on tenancies to a conflict condition. */
export function isTenancyConflictError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code !== 'P2002' && error.code !== 'P2004' && error.code !== 'P2010') {
      return false;
    }
    const text = `${error.message} ${JSON.stringify(error.meta ?? {})}`.toLowerCase();
    return (
      text.includes('tenancies_unit_no_overlap') ||
      text.includes('exclusion') ||
      text.includes('tenancies_application_id_key')
    );
  }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    const text = error.message.toLowerCase();
    return text.includes('tenancies_unit_no_overlap') || text.includes('23p01');
  }
  return false;
}

function duplicateApplicationError(): AppException {
  return AppException.conflict('You already have an active application for this unit', 'DUPLICATE_APPLICATION', [
    { field: 'unit_id', code: 'duplicate_application', issue: 'Withdraw or wait for a decision on the existing application' },
  ]);
}

function tenancyConflictError(): AppException {
  return AppException.conflict('The unit already has an overlapping tenancy for the proposed period', 'TENANCY_CONFLICT', [
    { field: 'proposed_move_in_date', code: 'tenancy_conflict', issue: 'Choose different dates or another unit' },
  ]);
}

@Injectable()
export class ApplicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {}

  async create(user: AuthenticatedUser, dto: CreateApplicationDto, requestId?: string): Promise<ApplicationDetailDto> {
    const now = new Date();
    const proposedMoveInDate = parseRequiredDateOnly(dto.proposed_move_in_date, 'proposed_move_in_date');

    const listing = await this.prisma.listing.findUnique({
      where: { id: dto.listing_id },
      select: {
        ...LISTING_SUMMARY_SELECT,
        landlordId: true,
        availableFrom: true,
        landlord: { select: { accountStatus: true } },
        units: { where: { isActive: true }, select: { id: true, label: true }, orderBy: [{ label: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!listing) {
      throw AppException.notFound('Listing not found');
    }
    if (listing.landlordId === user.userId) {
      throw AppException.unprocessable('You cannot apply to your own listing', 'SELF_APPLICATION', [
        { field: 'listing_id', code: 'self_application', issue: 'The listing belongs to you' },
      ]);
    }
    if (listing.status !== 'active' || listing.landlord.accountStatus !== 'active') {
      throw AppException.unprocessable('Listing is not accepting applications', 'LISTING_NOT_ACTIVE', [
        { field: 'listing_id', code: 'not_active', issue: 'Only active listings accept applications' },
      ]);
    }
    this.assertMoveInAllowed(proposedMoveInDate, listing.availableFrom);

    const unit = this.resolveRequiredUnit(listing.units, dto.unit_id);

    const duplicate = await this.prisma.rentalApplication.findFirst({
      where: {
        tenantId: user.userId,
        listingId: listing.id,
        unitId: unit.id,
        applicationStatus: { in: ['pending', 'under_review'] },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw duplicateApplicationError();
    }

    const tenantMessage = normalizeOptionalText(dto.tenant_message);
    const expiresAt = addDays(now, this.config.applicationValidityDays);

    let created: ApplicationDetailRecord;
    let notification: Notification | null;
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const application = await tx.rentalApplication.create({
          data: {
            listingId: listing.id,
            unitId: unit.id,
            tenantId: user.userId,
            landlordId: listing.landlordId,
            proposedMoveInDate,
            proposedDurationMonths: dto.proposed_duration_months,
            proposedRentPaise: BigInt(dto.proposed_rent_paise),
            tenantMessage,
            applicationStatus: 'pending',
            expiresAt,
          },
          include: APPLICATION_DETAIL_INCLUDE,
        });
        const createdNotification = await this.notifications.create(
          {
            userId: listing.landlordId,
            type: 'application_created',
            title: 'New rental application',
            body: `${listing.title}: ${dto.proposed_duration_months} month(s) from ${dto.proposed_move_in_date}`,
            payload: {
              application_id: application.id,
              listing_id: listing.id,
              unit_id: unit.id,
              status: application.applicationStatus,
            },
          },
          tx,
        );
        await this.audit.record(
          {
            actorId: user.userId,
            action: 'application.created',
            resourceType: 'rental_application',
            resourceId: application.id,
            metadata: {
              listing_id: listing.id,
              unit_id: unit.id,
              proposed_move_in_date: dto.proposed_move_in_date,
              proposed_duration_months: dto.proposed_duration_months,
              proposed_rent_paise: dto.proposed_rent_paise,
            },
            requestId,
          },
          tx,
        );
        return { application, notification: createdNotification };
      });
      created = outcome.application;
      notification = outcome.notification;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw duplicateApplicationError();
      }
      throw error;
    }

    this.realtime.applicationCreated(toApplicationDto(this.storage, created), created.landlordId);
    if (notification !== null) {
      this.realtime.notificationNew(notification);
    }
    return toApplicationDetailDto(this.storage, created, user.userId);
  }

  async list(user: AuthenticatedUser, query: ApplicationsQueryDto): Promise<Paginated<ApplicationDto>> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, applicationCursorSchema) : null;
    if (cursor !== null) {
      const owned = await this.prisma.rentalApplication.findFirst({
        where: { id: cursor.i, OR: [{ tenantId: user.userId }, { landlordId: user.userId }] },
        select: { id: true },
      });
      if (!owned) {
        throw invalidCursorException();
      }
    }

    const filters: Prisma.RentalApplicationWhereInput[] = [
      query.role === 'tenant'
        ? { tenantId: user.userId }
        : query.role === 'landlord'
          ? { landlordId: user.userId }
          : { OR: [{ tenantId: user.userId }, { landlordId: user.userId }] },
    ];
    if (query.status !== undefined) {
      filters.push({ applicationStatus: query.status });
    }
    if (query.listing_id !== undefined) {
      filters.push({ listingId: query.listing_id });
    }

    const rows = await this.prisma.rentalApplication.findMany({
      where: { AND: filters },
      include: APPLICATION_LIST_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map((row) => toApplicationDto(this.storage, row)),
      nextCursor,
      { limit },
    );
  }

  async getOne(user: AuthenticatedUser, id: string): Promise<ApplicationDetailDto> {
    const application = await this.prisma.rentalApplication.findUnique({
      where: { id },
      include: APPLICATION_DETAIL_INCLUDE,
    });
    if (!application || applicationRoleFor(application, user.userId) === null) {
      throw AppException.notFound('Application not found');
    }
    return toApplicationDetailDto(this.storage, application, user.userId);
  }

  async update(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateApplicationDto,
    requestId?: string,
  ): Promise<ApplicationDetailDto> {
    const outcome = await this.withLockedApplication(id, user.userId, async (tx, current, role) => {
      const tenantFieldsPresent =
        dto.tenant_message !== undefined ||
        dto.proposed_move_in_date !== undefined ||
        dto.proposed_duration_months !== undefined ||
        dto.proposed_rent_paise !== undefined;

      if (role === 'landlord') {
        if (dto.action !== 'start_review') {
          throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
            { field: 'action', code: 'required', issue: 'Landlord updates require action "start_review"' },
          ]);
        }
        if (tenantFieldsPresent) {
          throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
            { field: 'action', code: 'invalid', issue: 'Only the applicant can edit application terms or message' },
          ]);
        }
        const rule = assertApplicationAction(current.applicationStatus, 'start_review', 'landlord');
        const updated = await tx.rentalApplication.update({
          where: { id },
          data: { applicationStatus: rule.to },
          include: APPLICATION_DETAIL_INCLUDE,
        });
        const createdNotification = await this.notifications.create(
          {
            userId: current.tenantId,
            type: 'application_updated',
            title: rule.notificationTitle,
            body: `${current.listing.title}: your application is under review`,
            payload: {
              application_id: updated.id,
              listing_id: updated.listingId,
              status: updated.applicationStatus,
            },
          },
          tx,
        );
        await this.audit.record(
          {
            actorId: user.userId,
            action: rule.auditAction,
            resourceType: 'rental_application',
            resourceId: updated.id,
            metadata: {
              listing_id: updated.listingId,
              actor_role: role,
              previous_status: current.applicationStatus,
              status: updated.applicationStatus,
            },
            requestId,
          },
          tx,
        );
        return { updated, notification: createdNotification };
      }

      if (dto.action !== undefined) {
        throw AppException.forbidden('Only the listing landlord can start a review');
      }
      if (!tenantFieldsPresent) {
        throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
          {
            field: 'body',
            code: 'empty',
            issue: 'Provide at least one of tenant_message, proposed_move_in_date, proposed_duration_months, proposed_rent_paise',
          },
        ]);
      }
      assertApplicationEditable(current.applicationStatus);

      const data: Prisma.RentalApplicationUpdateInput = {};
      const changedFields: string[] = [];
      if (dto.tenant_message !== undefined) {
        data.tenantMessage = normalizeOptionalText(dto.tenant_message);
        changedFields.push('tenant_message');
      }
      if (dto.proposed_duration_months !== undefined) {
        data.proposedDurationMonths = dto.proposed_duration_months;
        changedFields.push('proposed_duration_months');
      }
      if (dto.proposed_rent_paise !== undefined) {
        data.proposedRentPaise = BigInt(dto.proposed_rent_paise);
        changedFields.push('proposed_rent_paise');
      }
      if (dto.proposed_move_in_date !== undefined) {
        const proposedMoveInDate = parseRequiredDateOnly(dto.proposed_move_in_date, 'proposed_move_in_date');
        await this.assertMoveInAllowedForListing(tx, current.listingId, proposedMoveInDate);
        data.proposedMoveInDate = proposedMoveInDate;
        changedFields.push('proposed_move_in_date');
      }

      const updated = await tx.rentalApplication.update({
        where: { id },
        data,
        include: APPLICATION_DETAIL_INCLUDE,
      });
      const createdNotification = await this.notifications.create(
        {
          userId: current.landlordId,
          type: 'application_updated',
          title: 'Application updated',
          body: `${current.listing.title}: the applicant updated their application`,
          payload: {
            application_id: updated.id,
            listing_id: updated.listingId,
            status: updated.applicationStatus,
          },
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'application.updated',
          resourceType: 'rental_application',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            actor_role: role,
            changed_fields: changedFields,
          },
          requestId,
        },
        tx,
      );
      return { updated, notification: createdNotification };
    });

    this.emitApplicationUpdated(outcome.updated, outcome.notification);
    return toApplicationDetailDto(this.storage, outcome.updated, user.userId);
  }

  async accept(user: AuthenticatedUser, id: string, requestId?: string): Promise<AcceptApplicationResponseDto> {
    const snapshot = await this.prisma.rentalApplication.findUnique({
      where: { id },
      select: { tenantId: true, landlordId: true },
    });
    if (!snapshot || applicationRoleFor(snapshot, user.userId) === null) {
      throw AppException.notFound('Application not found');
    }
    if (snapshot.landlordId !== user.userId) {
      throw AppException.forbidden('Only the listing landlord can accept applications');
    }

    const outcome = await this.prisma.$transaction(
      async (tx) => {
        const preliminary = await tx.rentalApplication.findUnique({
          where: { id },
          include: ACCEPT_APPLICATION_INCLUDE,
        });
        if (!preliminary) {
          throw AppException.notFound('Application not found');
        }
        if (preliminary.landlordId !== user.userId) {
          throw AppException.forbidden('Only the listing landlord can accept applications');
        }
        assertApplicationAction(preliminary.applicationStatus, 'accept', 'landlord');
        if (!preliminary.unitId || !preliminary.unit) {
          throw AppException.unprocessable('Application has no resolved rentable unit', 'UNIT_REQUIRED', [
            { field: 'unit_id', code: 'unit_required', issue: 'The application must reference a rentable unit' },
          ]);
        }
        const unitId = preliminary.unitId;

        const lockedUnit = await tx.$queryRaw<LockedRow[]>(
          Prisma.sql`SELECT id FROM rentable_units WHERE id = ${unitId}::uuid FOR UPDATE`,
        );
        if (lockedUnit.length === 0) {
          throw AppException.notFound('Unit not found');
        }
        const lockedApplication = await tx.$queryRaw<LockedRow[]>(
          Prisma.sql`SELECT id FROM rental_applications WHERE id = ${id}::uuid FOR UPDATE`,
        );
        if (lockedApplication.length === 0) {
          throw AppException.notFound('Application not found');
        }
        const current = await tx.rentalApplication.findUnique({
          where: { id },
          include: ACCEPT_APPLICATION_INCLUDE,
        });
        if (!current || !current.unit) {
          throw AppException.notFound('Application not found');
        }
        const rule = assertApplicationAction(current.applicationStatus, 'accept', 'landlord');

        const startDate = current.proposedMoveInDate;
        const endDate = leaseEndDate(startDate, current.proposedDurationMonths);
        const conflict = await tx.tenancy.findFirst({
          where: {
            unitId,
            tenancyStatus: { in: ['pending_agreement', 'active'] },
            startDate: { lte: endDate },
            OR: [{ endDate: null }, { endDate: { gte: startDate } }],
          },
          select: { id: true },
        });
        if (conflict) {
          throw tenancyConflictError();
        }

        const now = new Date();
        const updated = await tx.rentalApplication.update({
          where: { id },
          data: { applicationStatus: rule.to, decidedAt: now, decisionNote: null },
          include: ACCEPT_APPLICATION_INCLUDE,
        });

        const monthlyRentPaise =
          current.unit.monthlyRentOverridePaise ?? current.listing.monthlyRentPaise;
        const terms = {
          house_rules: current.listing.houseRules,
          utilities_included: current.listing.utilitiesIncluded,
          utilities_notes: current.listing.utilitiesNotes,
          minimum_stay_months: current.listing.minimumStayMonths,
          occupancy_limit: current.listing.occupancyLimit,
          proposed_duration_months: current.proposedDurationMonths,
        };

        let tenancy: Tenancy;
        try {
          tenancy = await tx.tenancy.create({
            data: {
              listingId: current.listingId,
              unitId,
              tenantId: current.tenantId,
              landlordId: current.landlordId,
              applicationId: current.id,
              startDate,
              endDate,
              monthlyRentPaise,
              securityDepositPaise: current.listing.securityDepositPaise,
              maintenanceChargePaise: current.listing.maintenanceChargePaise,
              maintenanceFrequency: current.listing.maintenanceFrequency,
              terms,
              tenancyStatus: 'pending_agreement',
              agreementStatus: 'not_uploaded',
            },
          });
        } catch (error) {
          if (isTenancyConflictError(error)) {
            throw tenancyConflictError();
          }
          throw error;
        }

        const applicationNotification = await this.notifications.create(
          {
            userId: current.tenantId,
            type: 'application_updated',
            title: rule.notificationTitle,
            body: `${current.listing.title}: your application was accepted`,
            payload: {
              application_id: updated.id,
              listing_id: updated.listingId,
              status: updated.applicationStatus,
              tenancy_id: tenancy.id,
            },
          },
          tx,
        );
        const tenancyNotification = await this.notifications.create(
          {
            userId: current.tenantId,
            type: 'tenancy_updated',
            title: 'Tenancy created — confirm terms',
            body: `Review and confirm the terms for ${current.listing.title}`,
            payload: {
              tenancy_id: tenancy.id,
              application_id: updated.id,
              listing_id: updated.listingId,
              status: tenancy.tenancyStatus,
            },
          },
          tx,
        );
        await this.audit.record(
          {
            actorId: user.userId,
            action: rule.auditAction,
            resourceType: 'rental_application',
            resourceId: updated.id,
            metadata: {
              listing_id: updated.listingId,
              unit_id: unitId,
              tenancy_id: tenancy.id,
              actor_role: 'landlord',
              previous_status: current.applicationStatus,
              status: updated.applicationStatus,
            },
            requestId,
          },
          tx,
        );
        await this.audit.record(
          {
            actorId: user.userId,
            action: 'tenancy.created',
            resourceType: 'tenancy',
            resourceId: tenancy.id,
            metadata: {
              application_id: updated.id,
              listing_id: updated.listingId,
              unit_id: unitId,
              start_date: formatDateOnly(startDate),
              end_date: formatDateOnly(endDate),
            },
            requestId,
          },
          tx,
        );

        return {
          updated,
          tenancy,
          notifications: [applicationNotification, tenancyNotification].filter(
            (row): row is Notification => row !== null,
          ),
        };
      },
      { maxWait: 10_000, timeout: 20_000 },
    );

    const applicationDto = toApplicationDetailDto(this.storage, outcome.updated, user.userId);
    const applicationSummary = toApplicationDto(this.storage, outcome.updated);
    const tenancyDto = toTenancySummaryDto(outcome.tenancy);
    const participantIds = [outcome.updated.tenantId, outcome.updated.landlordId];
    this.realtime.applicationUpdated(applicationSummary, participantIds, outcome.tenancy.id);
    this.realtime.tenancyUpdated(tenancyDto, participantIds);
    for (const row of outcome.notifications) {
      this.realtime.notificationNew(row);
    }
    return { application: applicationDto, tenancy: tenancyDto };
  }

  async reject(
    user: AuthenticatedUser,
    id: string,
    dto?: RejectApplicationDto,
    requestId?: string,
  ): Promise<ApplicationDetailDto> {
    const reason = normalizeOptionalText(dto?.reason);
    const outcome = await this.withLockedApplication(id, user.userId, async (tx, current, role) => {
      if (role !== 'landlord') {
        throw AppException.forbidden('Only the listing landlord can reject applications');
      }
      const rule = assertApplicationAction(current.applicationStatus, 'reject', 'landlord');
      const updated = await tx.rentalApplication.update({
        where: { id },
        data: { applicationStatus: rule.to, decisionNote: reason, decidedAt: new Date() },
        include: APPLICATION_DETAIL_INCLUDE,
      });
      const createdNotification = await this.notifications.create(
        {
          userId: current.tenantId,
          type: 'application_updated',
          title: rule.notificationTitle,
          body: `${current.listing.title}: your application was rejected`,
          payload: {
            application_id: updated.id,
            listing_id: updated.listingId,
            status: updated.applicationStatus,
          },
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: user.userId,
          action: rule.auditAction,
          resourceType: 'rental_application',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            actor_role: role,
            previous_status: current.applicationStatus,
            status: updated.applicationStatus,
            ...(reason !== null ? { reason } : {}),
          },
          requestId,
        },
        tx,
      );
      return { updated, notification: createdNotification };
    });

    this.emitApplicationUpdated(outcome.updated, outcome.notification);
    return toApplicationDetailDto(this.storage, outcome.updated, user.userId);
  }

  async withdraw(user: AuthenticatedUser, id: string, requestId?: string): Promise<ApplicationDetailDto> {
    const outcome = await this.withLockedApplication(id, user.userId, async (tx, current, role) => {
      if (role !== 'tenant') {
        throw AppException.forbidden('Only the applicant can withdraw this application');
      }
      const rule = assertApplicationAction(current.applicationStatus, 'withdraw', 'tenant');
      const updated = await tx.rentalApplication.update({
        where: { id },
        data: { applicationStatus: rule.to },
        include: APPLICATION_DETAIL_INCLUDE,
      });
      const createdNotification = await this.notifications.create(
        {
          userId: current.landlordId,
          type: 'application_updated',
          title: rule.notificationTitle,
          body: `${current.listing.title}: the applicant withdrew their application`,
          payload: {
            application_id: updated.id,
            listing_id: updated.listingId,
            status: updated.applicationStatus,
          },
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: user.userId,
          action: rule.auditAction,
          resourceType: 'rental_application',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            actor_role: role,
            previous_status: current.applicationStatus,
            status: updated.applicationStatus,
          },
          requestId,
        },
        tx,
      );
      return { updated, notification: createdNotification };
    });

    this.emitApplicationUpdated(outcome.updated, outcome.notification);
    return toApplicationDetailDto(this.storage, outcome.updated, user.userId);
  }

  private async withLockedApplication<T>(
    id: string,
    userId: string,
    handler: (tx: Prisma.TransactionClient, current: ApplicationDetailRecord, role: ApplicationRole) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<LockedRow[]>(
          Prisma.sql`SELECT id FROM rental_applications WHERE id = ${id}::uuid FOR UPDATE`,
        );
        if (locked.length === 0) {
          throw AppException.notFound('Application not found');
        }
        const current = await tx.rentalApplication.findUnique({
          where: { id },
          include: APPLICATION_DETAIL_INCLUDE,
        });
        if (!current) {
          throw AppException.notFound('Application not found');
        }
        const role = applicationRoleFor(current, userId);
        if (role === null) {
          throw AppException.notFound('Application not found');
        }
        return handler(tx, current, role);
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
  }

  private resolveRequiredUnit(units: UnitOption[], unitId: string | undefined): UnitOption {
    if (unitId !== undefined) {
      const match = units.find((unit) => unit.id === unitId);
      if (!match) {
        throw AppException.unprocessable('The selected unit does not belong to this listing', 'INVALID_UNIT', [
          { field: 'unit_id', code: 'invalid_unit', issue: 'Choose an active unit of this listing' },
        ]);
      }
      return match;
    }
    if (units.length === 0) {
      throw AppException.unprocessable('Listing has no active rentable unit', 'NO_ACTIVE_UNIT', [
        { field: 'listing_id', code: 'no_active_unit', issue: 'The listing has no active unit available' },
      ]);
    }
    if (units.length > 1) {
      throw AppException.unprocessable('Select a unit for this listing', 'UNIT_REQUIRED', [
        { field: 'unit_id', code: 'unit_required', issue: 'This listing has multiple units; choose one' },
      ]);
    }
    const onlyUnit = units[0];
    if (!onlyUnit) {
      throw AppException.unprocessable('Listing has no active rentable unit', 'NO_ACTIVE_UNIT');
    }
    return onlyUnit;
  }

  private assertMoveInAllowed(proposedMoveInDate: Date, availableFrom: Date): void {
    const today = startOfUtcDay(new Date());
    const availableDay = startOfUtcDay(availableFrom);
    const minimum = availableDay.getTime() > today.getTime() ? availableDay : today;
    if (proposedMoveInDate.getTime() < minimum.getTime()) {
      throw AppException.unprocessable('Move-in date is not available', 'MOVE_IN_DATE_UNAVAILABLE', [
        {
          field: 'proposed_move_in_date',
          code: 'unavailable',
          issue: `Move-in date must be on or after ${formatDateOnly(minimum)}`,
        },
      ]);
    }
  }

  private async assertMoveInAllowedForListing(
    tx: Prisma.TransactionClient,
    listingId: string,
    proposedMoveInDate: Date,
  ): Promise<void> {
    const listing = await tx.listing.findUnique({
      where: { id: listingId },
      select: { availableFrom: true },
    });
    if (!listing) {
      throw AppException.notFound('Listing not found');
    }
    this.assertMoveInAllowed(proposedMoveInDate, listing.availableFrom);
  }

  private emitApplicationUpdated(application: ApplicationDetailRecord, notification: Notification | null): void {
    this.realtime.applicationUpdated(toApplicationDto(this.storage, application), [
      application.tenantId,
      application.landlordId,
    ]);
    if (notification !== null) {
      this.realtime.notificationNew(notification);
    }
  }
}
