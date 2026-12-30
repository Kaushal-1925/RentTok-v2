import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type Notification, type PaymentMethod } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth';
import { formatDateOnly, startOfUtcDay } from '../common/date-only';
import { AppException, Paginated } from '../common/http';
import { normalizeOptionalText, parseRequiredDateOnly } from '../common/input';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import {
  MAX_DOCUMENT_BYTES,
  detectPdfJpgPng,
  type DetectedDocument,
} from '../common/upload/document-validation';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage';
import type {
  CorrectRentRecordDto,
  CreateRentRecordDto,
  DisputeRentRecordDto,
  RentRecordDetailDto,
  RentRecordDto,
  RentRecordsQueryDto,
} from './dto/rent-records.dto';
import {
  RENT_RECORD_BUCKET,
  RENT_RECORD_DISCLAIMER,
  RENT_RECORD_SIGNED_URL_TTL_SECONDS,
  assertRentRecordAction,
} from './rent-record-state';

const rentRecordCursorSchema = z.object({ i: z.string().uuid() });

const RECORD_INCLUDE = {
  tenancy: {
    select: {
      id: true,
      tenantId: true,
      landlordId: true,
      listing: { select: { title: true } },
    },
  },
} satisfies Prisma.RentRecordInclude;

type RentRecordWithContext = Prisma.RentRecordGetPayload<{ include: typeof RECORD_INCLUDE }>;

interface LockedRow {
  id: string;
}

interface UploadFileLike {
  buffer?: Buffer;
}

interface ParsedReceipt {
  buffer: Buffer;
  detected: DetectedDocument;
}

interface RentRecordInput {
  amountPaise: bigint;
  rentalPeriodStart: Date;
  rentalPeriodEnd: Date;
  paymentDate: Date;
  paymentMethod: PaymentMethod;
  transactionReference: string | null;
  notes: string | null;
}

interface RecordOutcome {
  record: RentRecordWithContext;
  notifications: Notification[];
}

function toBaseDto(record: RentRecordWithContext): RentRecordDto {
  return {
    id: record.id,
    tenancy_id: record.tenancyId,
    amount_paise: Number(record.amountPaise),
    currency: record.currency,
    rental_period_start: formatDateOnly(record.rentalPeriodStart),
    rental_period_end: formatDateOnly(record.rentalPeriodEnd),
    payment_date: formatDateOnly(record.paymentDate),
    payment_method: record.paymentMethod,
    transaction_reference: record.transactionReference,
    receipt_uploaded: record.receiptPath !== null,
    reported_by: record.reportedBy,
    acknowledgement_status: record.acknowledgementStatus,
    notes: record.notes,
    dispute_note: record.disputeNote,
    acknowledged_by: record.acknowledgedBy,
    acknowledged_at: record.acknowledgedAt ? record.acknowledgedAt.toISOString() : null,
    replaces_record_id: record.replacesRecordId,
    created_at: record.createdAt.toISOString(),
    updated_at: record.updatedAt.toISOString(),
    disclaimer: RENT_RECORD_DISCLAIMER,
  };
}

@Injectable()
export class RentRecordsService {
  private readonly logger = new Logger(RentRecordsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(
    user: AuthenticatedUser,
    tenancyId: string,
    dto: CreateRentRecordDto,
    file: UploadFileLike | undefined,
    requestId?: string,
  ): Promise<RentRecordDetailDto> {
    const tenancy = await this.requireTenancyParticipant(tenancyId, user.userId);
    this.assertTenancyAcceptsRecords(tenancy.tenancyStatus);

    const input = this.parseInput(dto, false);
    const receipt = this.parseReceipt(file);
    let writtenPath: string | null = null;
    let outcome: RecordOutcome;

    try {
      outcome = await this.prisma.$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<LockedRow[]>(
            Prisma.sql`SELECT id FROM tenancies WHERE id = ${tenancyId}::uuid FOR UPDATE`,
          );
          if (rows.length === 0) {
            throw AppException.notFound('Tenancy not found');
          }
          const current = await tx.tenancy.findUnique({
            where: { id: tenancyId },
            select: {
              id: true,
              tenantId: true,
              landlordId: true,
              tenancyStatus: true,
              listing: { select: { title: true } },
            },
          });
          if (!current || !this.isParticipant(current, user.userId)) {
            throw AppException.notFound('Tenancy not found');
          }
          this.assertTenancyAcceptsRecords(current.tenancyStatus);

          let receiptPath: string | null = null;
          if (receipt !== null) {
            receiptPath = `${tenancyId}/${randomUUID()}.${receipt.detected.extension}`;
            writtenPath = receiptPath;
            await this.storage.putObject({
              bucket: RENT_RECORD_BUCKET,
              path: receiptPath,
              body: receipt.buffer,
              contentType: receipt.detected.contentType,
              cacheControl: 'private, max-age=0, no-store',
            });
          }

          const record = await tx.rentRecord.create({
            data: {
              tenancyId,
              amountPaise: input.amountPaise,
              rentalPeriodStart: input.rentalPeriodStart,
              rentalPeriodEnd: input.rentalPeriodEnd,
              paymentDate: input.paymentDate,
              paymentMethod: input.paymentMethod,
              transactionReference: input.transactionReference,
              notes: input.notes,
              receiptPath,
              reportedBy: user.userId,
            },
            include: RECORD_INCLUDE,
          });

          const counterpartId =
            current.tenantId === user.userId ? current.landlordId : current.tenantId;
          const actorRole = current.tenantId === user.userId ? 'tenant' : 'landlord';
          const notifications: Notification[] = [];
          const notification = await this.notifications.create(
            {
              userId: counterpartId,
              type: 'rent_record_updated',
              title: 'Rent payment reported',
              body: `${current.listing.title}: the ${actorRole} reported a rent payment for ${formatDateOnly(
                input.rentalPeriodStart,
              )} to ${formatDateOnly(input.rentalPeriodEnd)}. It is self-reported and not verified by Rentok.`,
              payload: {
                tenancy_id: tenancyId,
                rent_record_id: record.id,
                acknowledgement_status: record.acknowledgementStatus,
                reported_by: user.userId,
                amount_paise: Number(record.amountPaise),
                rental_period_start: formatDateOnly(record.rentalPeriodStart),
                rental_period_end: formatDateOnly(record.rentalPeriodEnd),
              },
            },
            tx,
          );
          if (notification !== null) {
            notifications.push(notification);
          }

          await this.audit.record(
            {
              actorId: user.userId,
              action: 'rent_record.created',
              resourceType: 'rent_record',
              resourceId: record.id,
              metadata: {
                tenancy_id: tenancyId,
                amount_paise: Number(record.amountPaise),
                rental_period_start: formatDateOnly(record.rentalPeriodStart),
                rental_period_end: formatDateOnly(record.rentalPeriodEnd),
                payment_method: record.paymentMethod,
                receipt_uploaded: receiptPath !== null,
                actor_role: actorRole,
              },
              requestId,
            },
            tx,
          );

          return { record, notifications };
        },
        { maxWait: 10_000, timeout: 20_000 },
      );
    } catch (error) {
      if (writtenPath !== null) {
        await this.storage.deleteObject(RENT_RECORD_BUCKET, writtenPath).catch(() => undefined);
      }
      throw error;
    }

    this.deliverAll(outcome.notifications);
    return this.toDetailDto(outcome.record);
  }

  async list(
    user: AuthenticatedUser,
    tenancyId: string,
    query: RentRecordsQueryDto,
  ): Promise<Paginated<RentRecordDto>> {
    await this.requireTenancyParticipant(tenancyId, user.userId);
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, rentRecordCursorSchema) : null;

    const filters: Prisma.RentRecordWhereInput[] = [{ tenancyId }];
    if (query.status !== undefined) {
      filters.push({ acknowledgementStatus: query.status });
    }
    if (cursor !== null) {
      const anchor = await this.prisma.rentRecord.findFirst({
        where: { id: cursor.i, tenancyId },
        select: { id: true, rentalPeriodStart: true },
      });
      if (!anchor) {
        throw invalidCursorException();
      }
      filters.push({
        OR: [
          { rentalPeriodStart: { lt: anchor.rentalPeriodStart } },
          { rentalPeriodStart: anchor.rentalPeriodStart, id: { lt: anchor.id } },
        ],
      });
    }

    const rows = await this.prisma.rentRecord.findMany({
      where: { AND: filters },
      include: RECORD_INCLUDE,
      orderBy: [{ rentalPeriodStart: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map((row) => toBaseDto(row)),
      nextCursor,
      { limit },
    );
  }

  async getOne(user: AuthenticatedUser, id: string): Promise<RentRecordDetailDto> {
    const record = await this.prisma.rentRecord.findUnique({ where: { id }, include: RECORD_INCLUDE });
    if (!record || !this.isParticipant(record.tenancy, user.userId)) {
      throw AppException.notFound('Rent record not found');
    }
    return this.toDetailDto(record);
  }

  async acknowledge(
    user: AuthenticatedUser,
    id: string,
    requestId?: string,
  ): Promise<RentRecordDetailDto> {
    const outcome = await this.withLockedRecord(id, user.userId, async (tx, record) => {
      if (record.reportedBy === user.userId) {
        throw AppException.forbidden('You cannot acknowledge a rent record you reported');
      }
      assertRentRecordAction(record.acknowledgementStatus, 'acknowledge');
      const now = new Date();
      const updated = await tx.rentRecord.update({
        where: { id },
        data: {
          acknowledgementStatus: 'acknowledged',
          acknowledgedBy: user.userId,
          acknowledgedAt: now,
        },
        include: RECORD_INCLUDE,
      });
      const notifications: Notification[] = [];
      const notification = await this.notifications.create(
        {
          userId: updated.reportedBy,
          type: 'rent_record_updated',
          title: 'Rent payment acknowledged',
          body: `${updated.tenancy.listing.title}: the counterpart acknowledged the rent record for ${formatDateOnly(
            updated.rentalPeriodStart,
          )} to ${formatDateOnly(updated.rentalPeriodEnd)}`,
          payload: {
            tenancy_id: updated.tenancyId,
            rent_record_id: updated.id,
            acknowledgement_status: updated.acknowledgementStatus,
            acknowledged_by: user.userId,
          },
        },
        tx,
      );
      if (notification !== null) {
        notifications.push(notification);
      }
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'rent_record.acknowledged',
          resourceType: 'rent_record',
          resourceId: updated.id,
          metadata: {
            tenancy_id: updated.tenancyId,
            previous_status: record.acknowledgementStatus,
            status: updated.acknowledgementStatus,
            acknowledged_by: user.userId,
          },
          requestId,
        },
        tx,
      );
      return { record: updated, notifications };
    });

    this.deliverAll(outcome.notifications);
    return this.toDetailDto(outcome.record);
  }

  async dispute(
    user: AuthenticatedUser,
    id: string,
    dto: DisputeRentRecordDto,
    requestId?: string,
  ): Promise<RentRecordDetailDto> {
    const note = dto.note.trim();
    if (note.length === 0) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'note', code: 'required', issue: 'A dispute note is required' },
      ]);
    }

    const outcome = await this.withLockedRecord(id, user.userId, async (tx, record) => {
      if (record.reportedBy === user.userId) {
        throw AppException.forbidden('You cannot dispute a rent record you reported');
      }
      assertRentRecordAction(record.acknowledgementStatus, 'dispute');
      const updated = await tx.rentRecord.update({
        where: { id },
        data: {
          acknowledgementStatus: 'disputed',
          disputeNote: note,
        },
        include: RECORD_INCLUDE,
      });
      const notifications: Notification[] = [];
      const notification = await this.notifications.create(
        {
          userId: updated.reportedBy,
          type: 'rent_record_updated',
          title: 'Rent payment disputed',
          body: `${updated.tenancy.listing.title}: the counterpart disputed the rent record for ${formatDateOnly(
            updated.rentalPeriodStart,
          )} to ${formatDateOnly(updated.rentalPeriodEnd)}`,
          payload: {
            tenancy_id: updated.tenancyId,
            rent_record_id: updated.id,
            acknowledgement_status: updated.acknowledgementStatus,
            dispute_note: note,
          },
        },
        tx,
      );
      if (notification !== null) {
        notifications.push(notification);
      }
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'rent_record.disputed',
          resourceType: 'rent_record',
          resourceId: updated.id,
          metadata: {
            tenancy_id: updated.tenancyId,
            previous_status: record.acknowledgementStatus,
            status: updated.acknowledgementStatus,
            dispute_note: note,
          },
          requestId,
        },
        tx,
      );
      return { record: updated, notifications };
    });

    this.deliverAll(outcome.notifications);
    return this.toDetailDto(outcome.record);
  }

  async correct(
    user: AuthenticatedUser,
    id: string,
    dto: CorrectRentRecordDto,
    file: UploadFileLike | undefined,
    requestId?: string,
  ): Promise<RentRecordDetailDto> {
    const existing = await this.prisma.rentRecord.findUnique({ where: { id }, include: RECORD_INCLUDE });
    if (!existing || !this.isParticipant(existing.tenancy, user.userId)) {
      throw AppException.notFound('Rent record not found');
    }
    if (existing.reportedBy !== user.userId) {
      throw AppException.forbidden('Only the original reporter can correct this rent record');
    }
    assertRentRecordAction(existing.acknowledgementStatus, 'correct');

    const input = this.parseInput(dto, true);
    if (input.notes === null) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'notes', code: 'required', issue: 'A correction note is required' },
      ]);
    }
    const receipt = this.parseReceipt(file);
    let writtenPath: string | null = null;
    let outcome: RecordOutcome;

    try {
      outcome = await this.prisma.$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<LockedRow[]>(
            Prisma.sql`SELECT id FROM rent_records WHERE id = ${id}::uuid FOR UPDATE`,
          );
          if (rows.length === 0) {
            throw AppException.notFound('Rent record not found');
          }
          const current = await tx.rentRecord.findUnique({ where: { id }, include: RECORD_INCLUDE });
          if (!current || !this.isParticipant(current.tenancy, user.userId)) {
            throw AppException.notFound('Rent record not found');
          }
          if (current.reportedBy !== user.userId) {
            throw AppException.forbidden('Only the original reporter can correct this rent record');
          }
          assertRentRecordAction(current.acknowledgementStatus, 'correct');

          let receiptPath: string | null = null;
          if (receipt !== null) {
            receiptPath = `${current.tenancyId}/${randomUUID()}.${receipt.detected.extension}`;
            writtenPath = receiptPath;
            await this.storage.putObject({
              bucket: RENT_RECORD_BUCKET,
              path: receiptPath,
              body: receipt.buffer,
              contentType: receipt.detected.contentType,
              cacheControl: 'private, max-age=0, no-store',
            });
          }

          await tx.rentRecord.update({
            where: { id },
            data: { acknowledgementStatus: 'cancelled' },
          });
          const replacement = await tx.rentRecord.create({
            data: {
              tenancyId: current.tenancyId,
              amountPaise: input.amountPaise,
              rentalPeriodStart: input.rentalPeriodStart,
              rentalPeriodEnd: input.rentalPeriodEnd,
              paymentDate: input.paymentDate,
              paymentMethod: input.paymentMethod,
              transactionReference: input.transactionReference,
              notes: input.notes,
              receiptPath,
              reportedBy: user.userId,
              replacesRecordId: current.id,
            },
            include: RECORD_INCLUDE,
          });

          const counterpartId =
            current.tenancy.tenantId === user.userId
              ? current.tenancy.landlordId
              : current.tenancy.tenantId;
          const notifications: Notification[] = [];
          const notification = await this.notifications.create(
            {
              userId: counterpartId,
              type: 'rent_record_updated',
              title: 'Rent payment record corrected',
              body: `${current.tenancy.listing.title}: the reporter corrected the rent record for ${formatDateOnly(
                input.rentalPeriodStart,
              )} to ${formatDateOnly(input.rentalPeriodEnd)}. The previous record was cancelled.`,
              payload: {
                tenancy_id: current.tenancyId,
                rent_record_id: replacement.id,
                replaces_record_id: current.id,
                acknowledgement_status: replacement.acknowledgementStatus,
                amount_paise: Number(replacement.amountPaise),
              },
            },
            tx,
          );
          if (notification !== null) {
            notifications.push(notification);
          }

          await this.audit.record(
            {
              actorId: user.userId,
              action: 'rent_record.corrected',
              resourceType: 'rent_record',
              resourceId: current.id,
              metadata: {
                tenancy_id: current.tenancyId,
                previous_status: current.acknowledgementStatus,
                status: 'cancelled',
                replacement_record_id: replacement.id,
                amount_paise: Number(replacement.amountPaise),
                receipt_uploaded: receiptPath !== null,
              },
              requestId,
            },
            tx,
          );

          return { record: replacement, notifications };
        },
        { maxWait: 10_000, timeout: 20_000 },
      );
    } catch (error) {
      if (writtenPath !== null) {
        await this.storage.deleteObject(RENT_RECORD_BUCKET, writtenPath).catch(() => undefined);
      }
      throw error;
    }

    this.deliverAll(outcome.notifications);
    return this.toDetailDto(outcome.record);
  }

  private async withLockedRecord<T>(
    id: string,
    userId: string,
    handler: (tx: Prisma.TransactionClient, record: RentRecordWithContext) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<LockedRow[]>(
          Prisma.sql`SELECT id FROM rent_records WHERE id = ${id}::uuid FOR UPDATE`,
        );
        if (rows.length === 0) {
          throw AppException.notFound('Rent record not found');
        }
        const record = await tx.rentRecord.findUnique({ where: { id }, include: RECORD_INCLUDE });
        if (!record || !this.isParticipant(record.tenancy, userId)) {
          throw AppException.notFound('Rent record not found');
        }
        return handler(tx, record);
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
  }

  private async requireTenancyParticipant(
    tenancyId: string,
    userId: string,
  ): Promise<{
    id: string;
    tenantId: string;
    landlordId: string;
    tenancyStatus: 'pending_agreement' | 'active' | 'completed' | 'terminated' | 'disputed';
  }> {
    const tenancy = await this.prisma.tenancy.findUnique({
      where: { id: tenancyId },
      select: { id: true, tenantId: true, landlordId: true, tenancyStatus: true },
    });
    if (!tenancy || !this.isParticipant(tenancy, userId)) {
      throw AppException.notFound('Tenancy not found');
    }
    return tenancy;
  }

  private isParticipant(
    tenancy: { tenantId: string; landlordId: string },
    userId: string,
  ): boolean {
    return tenancy.tenantId === userId || tenancy.landlordId === userId;
  }

  private assertTenancyAcceptsRecords(status: string): void {
    if (status === 'active' || status === 'completed') {
      return;
    }
    throw AppException.unprocessable(
      'Rent records can only be added to active or completed tenancies',
      'BUSINESS_RULE_VIOLATION',
      [
        {
          field: 'tenancy_status',
          code: 'invalid_tenancy_status',
          issue: 'Only active or completed tenancies accept rent records',
        },
      ],
    );
  }

  private parseInput(dto: CreateRentRecordDto, requireNotes: boolean): RentRecordInput {
    const rentalPeriodStart = parseRequiredDateOnly(dto.rental_period_start, 'rental_period_start');
    const rentalPeriodEnd = parseRequiredDateOnly(dto.rental_period_end, 'rental_period_end');
    const paymentDate = parseRequiredDateOnly(dto.payment_date, 'payment_date');

    if (rentalPeriodEnd.getTime() < rentalPeriodStart.getTime()) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        {
          field: 'rental_period_end',
          code: 'invalid_range',
          issue: 'rental_period_end must be on or after rental_period_start',
        },
      ]);
    }
    if (paymentDate.getTime() > startOfUtcDay(new Date()).getTime()) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'payment_date', code: 'future_date', issue: 'payment_date cannot be in the future' },
      ]);
    }
    if (!Number.isSafeInteger(dto.amount_paise) || dto.amount_paise <= 0) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'amount_paise', code: 'invalid', issue: 'amount_paise must be a positive integer' },
      ]);
    }

    const transactionReference = normalizeOptionalText(dto.transaction_reference);
    const notes = normalizeOptionalText(dto.notes);
    if (requireNotes && notes === null) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'notes', code: 'required', issue: 'A correction note is required' },
      ]);
    }
    return {
      amountPaise: BigInt(dto.amount_paise),
      rentalPeriodStart,
      rentalPeriodEnd,
      paymentDate,
      paymentMethod: dto.payment_method,
      transactionReference,
      notes,
    };
  }

  private parseReceipt(file: UploadFileLike | undefined): ParsedReceipt | null {
    if (file === undefined) {
      return null;
    }
    if (!Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw AppException.badRequest('A receipt file is required', 'VALIDATION_ERROR', [
        { field: 'receipt', code: 'required', issue: 'Attach a PDF/JPG/PNG file in the "receipt" field' },
      ]);
    }
    if (file.buffer.length > MAX_DOCUMENT_BYTES) {
      throw new AppException('PAYLOAD_TOO_LARGE', 'Uploaded file is too large', 413, [
        { field: 'receipt', code: 'file_too_large', issue: 'Receipt must be at most 15 MB' },
      ]);
    }
    const detected = detectPdfJpgPng(file.buffer);
    if (detected === null) {
      throw new AppException(
        'UNSUPPORTED_MEDIA_TYPE',
        'Only PDF, JPG or PNG receipt documents are supported',
        415,
      );
    }
    return { buffer: file.buffer, detected };
  }

  private async toDetailDto(record: RentRecordWithContext): Promise<RentRecordDetailDto> {
    let receiptUrl: string | null = null;
    if (record.receiptPath !== null) {
      try {
        receiptUrl = await this.storage.signedUrl(
          RENT_RECORD_BUCKET,
          record.receiptPath,
          RENT_RECORD_SIGNED_URL_TTL_SECONDS,
        );
      } catch (error) {
        this.logger.warn(
          `Could not sign rent receipt ${record.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { ...toBaseDto(record), receipt_url: receiptUrl };
  }

  private deliverAll(notifications: Notification[]): void {
    for (const notification of notifications) {
      this.notifications.deliver(notification);
    }
  }
}
