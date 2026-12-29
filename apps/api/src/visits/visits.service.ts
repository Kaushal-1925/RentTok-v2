import { Injectable } from '@nestjs/common';
import { Prisma, type Notification, type VisitStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth';
import { formatDateOnly, startOfUtcDay } from '../common/date-only';
import { AppException, Paginated } from '../common/http';
import { normalizeOptionalText, parseRequiredDateOnly } from '../common/input';
import {
  LISTING_SUMMARY_SELECT,
  USER_CARD_SELECT,
  toListingSummary,
  toUserCard,
} from '../common/interactions';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { StorageService } from '../storage';
import type {
  CancelVisitDto,
  CreateVisitDto,
  UpdateVisitDto,
  VisitsQueryDto,
  VisitDetailDto,
  VisitDto,
} from './dto/visits.dto';
import { assertVisitAction, assertVisitCancellable, visitRoleFor, type VisitTimeSlot } from './visit-state';
import { z } from 'zod';

const visitCursorSchema = z.object({ i: z.string().uuid() });

const VISIT_LIST_INCLUDE = {
  listing: { select: LISTING_SUMMARY_SELECT },
  unit: { select: { id: true, label: true } },
} satisfies Prisma.PropertyVisitInclude;

type VisitListRecord = Prisma.PropertyVisitGetPayload<{ include: typeof VISIT_LIST_INCLUDE }>;

const VISIT_DETAIL_INCLUDE = {
  listing: { select: LISTING_SUMMARY_SELECT },
  unit: { select: { id: true, label: true } },
  tenant: { select: USER_CARD_SELECT },
  landlord: { select: USER_CARD_SELECT },
} satisfies Prisma.PropertyVisitInclude;

type VisitDetailRecord = Prisma.PropertyVisitGetPayload<{ include: typeof VISIT_DETAIL_INCLUDE }>;

interface LockedVisitRow {
  id: string;
}

function toVisitDto(storage: StorageService, visit: VisitListRecord): VisitDto {
  return {
    id: visit.id,
    listing_id: visit.listingId,
    listing: toListingSummary(storage, visit.listing),
    unit_id: visit.unitId,
    unit_label: visit.unit ? visit.unit.label : null,
    tenant_id: visit.tenantId,
    landlord_id: visit.landlordId,
    requested_date: formatDateOnly(visit.requestedDate),
    requested_time_slot: visit.requestedTimeSlot as VisitTimeSlot,
    proposed_date: visit.proposedDate ? formatDateOnly(visit.proposedDate) : null,
    proposed_time_slot: visit.proposedTimeSlot as VisitTimeSlot | null,
    status: visit.status,
    notes: visit.notes,
    response_note: visit.responseNote,
    cancellation_reason: visit.cancellationReason,
    created_at: visit.createdAt.toISOString(),
    updated_at: visit.updatedAt.toISOString(),
  };
}

function toVisitDetailDto(storage: StorageService, visit: VisitDetailRecord, viewerId: string): VisitDetailDto {
  const tenant = toUserCard(visit.tenant);
  const landlord = toUserCard(visit.landlord);
  return {
    ...toVisitDto(storage, visit),
    tenant,
    landlord,
    counterpart: visit.tenantId === viewerId ? landlord : tenant,
  };
}

function invalidTransitionMessage(status: VisitStatus, action: string): AppException {
  return new AppException('INVALID_STATE_TRANSITION', `Visit in status "${status}" cannot apply action "${action}"`, 400, [
    { field: 'status', code: 'invalid_transition', issue: `Action "${action}" is not allowed from "${status}"` },
  ]);
}

@Injectable()
export class VisitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {}

  async create(user: AuthenticatedUser, dto: CreateVisitDto, requestId?: string): Promise<VisitDetailDto> {
    const requestedDate = parseRequiredDateOnly(dto.requested_date, 'requested_date');
    const today = startOfUtcDay(new Date());
    if (requestedDate.getTime() < today.getTime()) {
      throw AppException.unprocessable('Requested date cannot be in the past', 'BUSINESS_RULE_VIOLATION', [
        { field: 'requested_date', code: 'past_date', issue: 'Choose today or a later date' },
      ]);
    }

    const listing = await this.prisma.listing.findUnique({
      where: { id: dto.listing_id },
      select: {
        ...LISTING_SUMMARY_SELECT,
        landlordId: true,
        landlord: { select: { accountStatus: true } },
        units: { where: { isActive: true }, select: { id: true, label: true } },
      },
    });
    if (!listing) {
      throw AppException.notFound('Listing not found');
    }
    if (listing.landlordId === user.userId) {
      throw AppException.unprocessable('You cannot request a visit to your own listing', 'SELF_VISIT', [
        { field: 'listing_id', code: 'self_visit', issue: 'The listing belongs to you' },
      ]);
    }
    if (listing.status !== 'active' || listing.landlord.accountStatus !== 'active') {
      throw AppException.unprocessable('Listing is not accepting visit requests', 'LISTING_NOT_ACTIVE', [
        { field: 'listing_id', code: 'not_active', issue: 'Only active listings accept visit requests' },
      ]);
    }

    const resolvedUnit = this.resolveUnit(listing.units, dto.unit_id);
    const unitId = resolvedUnit?.id ?? null;

    const duplicate = await this.prisma.propertyVisit.findFirst({
      where: {
        tenantId: user.userId,
        listingId: listing.id,
        requestedDate,
        requestedTimeSlot: dto.requested_time_slot,
        status: 'requested',
      },
      select: { id: true },
    });
    if (duplicate) {
      throw duplicateVisitError();
    }

    const notes = normalizeOptionalText(dto.notes);
    let created: VisitDetailRecord;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const visit = await tx.propertyVisit.create({
          data: {
            listingId: listing.id,
            unitId,
            tenantId: user.userId,
            landlordId: listing.landlordId,
            requestedDate,
            requestedTimeSlot: dto.requested_time_slot,
            notes,
            status: 'requested',
          },
          include: VISIT_DETAIL_INCLUDE,
        });
        const notification = await this.notifications.create(
          {
            userId: listing.landlordId,
            type: 'visit_created',
            title: 'New visit request',
            body: `${listing.title}: ${dto.requested_date} (${dto.requested_time_slot})`,
            payload: { visit_id: visit.id, listing_id: listing.id, status: visit.status },
          },
          tx,
        );
        await this.audit.record(
          {
            actorId: user.userId,
            action: 'visit.created',
            resourceType: 'property_visit',
            resourceId: visit.id,
            metadata: {
              listing_id: listing.id,
              unit_id: unitId,
              requested_date: dto.requested_date,
              requested_time_slot: dto.requested_time_slot,
            },
            requestId,
          },
          tx,
        );
        return { visit, notification };
      });
      created = result.visit;
      this.emitVisitUpdated(result.visit, result.notification);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw duplicateVisitError();
      }
      throw error;
    }

    return toVisitDetailDto(this.storage, created, user.userId);
  }

  async list(user: AuthenticatedUser, query: VisitsQueryDto): Promise<Paginated<VisitDto>> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, visitCursorSchema) : null;
    if (cursor !== null) {
      const owned = await this.prisma.propertyVisit.findFirst({
        where: { id: cursor.i, OR: [{ tenantId: user.userId }, { landlordId: user.userId }] },
        select: { id: true },
      });
      if (!owned) {
        throw invalidCursorException();
      }
    }

    const filters: Prisma.PropertyVisitWhereInput[] = [
      query.role === 'tenant'
        ? { tenantId: user.userId }
        : query.role === 'landlord'
          ? { landlordId: user.userId }
          : { OR: [{ tenantId: user.userId }, { landlordId: user.userId }] },
    ];
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.listing_id !== undefined) {
      filters.push({ listingId: query.listing_id });
    }

    const rows = await this.prisma.propertyVisit.findMany({
      where: { AND: filters },
      include: VISIT_LIST_INCLUDE,
      orderBy: [{ requestedDate: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map((row) => toVisitDto(this.storage, row)),
      nextCursor,
      { limit },
    );
  }

  async getOne(user: AuthenticatedUser, id: string): Promise<VisitDetailDto> {
    const visit = await this.prisma.propertyVisit.findUnique({
      where: { id },
      include: VISIT_DETAIL_INCLUDE,
    });
    if (!visit || visitRoleFor(visit, user.userId) === null) {
      throw AppException.notFound('Visit not found');
    }
    return toVisitDetailDto(this.storage, visit, user.userId);
  }

  async update(user: AuthenticatedUser, id: string, dto: UpdateVisitDto, requestId?: string): Promise<VisitDetailDto> {
    const today = startOfUtcDay(new Date());
    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedVisitRow[]>(
        Prisma.sql`SELECT id FROM property_visits WHERE id = ${id}::uuid FOR UPDATE`,
      );
      if (locked.length === 0) {
        throw AppException.notFound('Visit not found');
      }
      const current = await tx.propertyVisit.findUnique({
        where: { id },
        include: VISIT_DETAIL_INCLUDE,
      });
      if (!current) {
        throw AppException.notFound('Visit not found');
      }
      const role = visitRoleFor(current, user.userId);
      if (role === null) {
        throw AppException.notFound('Visit not found');
      }
      const rule = assertVisitAction(current.status, dto.action, role);
      const data = this.buildTransitionData(current, dto, today);
      const updated = await tx.propertyVisit.update({
        where: { id },
        data: { ...data, status: rule.to },
        include: VISIT_DETAIL_INCLUDE,
      });
      const recipientId = role === 'tenant' ? current.landlordId : current.tenantId;
      const createdNotification = await this.notifications.create(
        {
          userId: recipientId,
          type: 'visit_updated',
          title: rule.notificationTitle,
          body: `${current.listing.title}: ${formatDateOnly(updated.requestedDate)} (${updated.requestedTimeSlot})`,
          payload: { visit_id: updated.id, listing_id: updated.listingId, status: updated.status },
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: user.userId,
          action: rule.auditAction,
          resourceType: 'property_visit',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            actor_role: role,
            previous_status: current.status,
            status: updated.status,
          },
          requestId,
        },
        tx,
      );
      return { visit: updated, notification: createdNotification };
    });

    this.emitVisitUpdated(outcome.visit, outcome.notification);
    return toVisitDetailDto(this.storage, outcome.visit, user.userId);
  }

  async cancel(user: AuthenticatedUser, id: string, dto?: CancelVisitDto, requestId?: string): Promise<VisitDetailDto> {
    const reason = normalizeOptionalText(dto?.reason);
    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedVisitRow[]>(
        Prisma.sql`SELECT id FROM property_visits WHERE id = ${id}::uuid FOR UPDATE`,
      );
      if (locked.length === 0) {
        throw AppException.notFound('Visit not found');
      }
      const current = await tx.propertyVisit.findUnique({
        where: { id },
        include: VISIT_DETAIL_INCLUDE,
      });
      if (!current) {
        throw AppException.notFound('Visit not found');
      }
      const role = visitRoleFor(current, user.userId);
      if (role === null) {
        throw AppException.notFound('Visit not found');
      }
      assertVisitCancellable(current.status);
      const updated = await tx.propertyVisit.update({
        where: { id },
        data: { status: 'cancelled', cancellationReason: reason },
        include: VISIT_DETAIL_INCLUDE,
      });
      const recipientId = role === 'tenant' ? current.landlordId : current.tenantId;
      const createdNotification = await this.notifications.create(
        {
          userId: recipientId,
          type: 'visit_updated',
          title: 'Visit cancelled',
          body: `${current.listing.title}: ${formatDateOnly(updated.requestedDate)} (${updated.requestedTimeSlot})`,
          payload: { visit_id: updated.id, listing_id: updated.listingId, status: updated.status },
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'visit.cancelled',
          resourceType: 'property_visit',
          resourceId: updated.id,
          metadata: {
            listing_id: updated.listingId,
            actor_role: role,
            previous_status: current.status,
            status: updated.status,
            ...(reason !== null ? { reason } : {}),
          },
          requestId,
        },
        tx,
      );
      return { visit: updated, notification: createdNotification };
    });

    this.emitVisitUpdated(outcome.visit, outcome.notification);
    return toVisitDetailDto(this.storage, outcome.visit, user.userId);
  }

  private resolveUnit(
    units: { id: string; label: string }[],
    unitId: string | undefined,
  ): { id: string; label: string } | null {
    if (unitId !== undefined) {
      const match = units.find((unit) => unit.id === unitId);
      if (!match) {
        throw AppException.unprocessable('The selected unit does not belong to this listing', 'INVALID_UNIT', [
          { field: 'unit_id', code: 'invalid_unit', issue: 'Choose an active unit of this listing' },
        ]);
      }
      return match;
    }
    return units.length === 1 ? (units[0] ?? null) : null;
  }

  private buildTransitionData(
    current: VisitDetailRecord,
    dto: UpdateVisitDto,
    today: Date,
  ): Prisma.PropertyVisitUpdateInput {
    switch (dto.action) {
      case 'reschedule': {
        if (dto.proposed_date === undefined || dto.proposed_time_slot === undefined) {
          const details = [];
          if (dto.proposed_date === undefined) {
            details.push({ field: 'proposed_date', code: 'required', issue: 'proposed_date is required to reschedule' });
          }
          if (dto.proposed_time_slot === undefined) {
            details.push({
              field: 'proposed_time_slot',
              code: 'required',
              issue: 'proposed_time_slot is required to reschedule',
            });
          }
          throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', details);
        }
        const proposedDate = parseRequiredDateOnly(dto.proposed_date, 'proposed_date');
        if (proposedDate.getTime() < today.getTime()) {
          throw AppException.unprocessable('Proposed date cannot be in the past', 'BUSINESS_RULE_VIOLATION', [
            { field: 'proposed_date', code: 'past_date', issue: 'Choose today or a later date' },
          ]);
        }
        return {
          proposedDate,
          proposedTimeSlot: dto.proposed_time_slot,
          responseNote: normalizeOptionalText(dto.note),
        };
      }
      case 'reject':
        return { responseNote: normalizeOptionalText(dto.reason) };
      case 'accept_reschedule': {
        if (!current.proposedDate || !current.proposedTimeSlot) {
          throw invalidTransitionMessage(current.status, dto.action);
        }
        return {
          requestedDate: current.proposedDate,
          requestedTimeSlot: current.proposedTimeSlot,
          proposedDate: null,
          proposedTimeSlot: null,
        };
      }
      case 'accept':
      case 'complete':
        return {};
      default: {
        const exhaustive: never = dto.action;
        throw new Error(`Unhandled visit action: ${String(exhaustive)}`);
      }
    }
  }

  private emitVisitUpdated(visit: VisitDetailRecord, notification: Notification | null): void {
    this.realtime.visitUpdated(toVisitDto(this.storage, visit), [visit.tenantId, visit.landlordId]);
    if (notification !== null) {
      this.realtime.notificationNew(notification);
    }
  }
}

function duplicateVisitError(): AppException {
  return AppException.conflict('You already have an open visit request for this listing, date and slot', 'DUPLICATE_VISIT', [
    { field: 'requested_date', code: 'duplicate_visit', issue: 'Cancel or wait for a decision on the existing request first' },
  ]);
}
