import { Injectable } from '@nestjs/common';
import { Prisma, type Message, type Notification } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth';
import { AppException, Paginated } from '../common/http';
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
  ConversationDto,
  ConversationsQueryDto,
  CreateConversationDto,
  MarkReadDto,
  MessageDto,
  MessageReadResponseDto,
  MessagesQueryDto,
  SendMessageDto,
} from './dto/conversations.dto';

const conversationCursorSchema = z.object({ t: z.string().nullable(), i: z.string().uuid() });
const messageCursorSchema = z.union([
  z.object({ t: z.string(), i: z.string().uuid() }),
  z.object({ a: z.string().uuid() }),
]);
type MessageCursor = z.infer<typeof messageCursorSchema>;

const CONVERSATION_INCLUDE = {
  listing: { select: LISTING_SUMMARY_SELECT },
  tenant: { select: USER_CARD_SELECT },
  landlord: { select: USER_CARD_SELECT },
} satisfies Prisma.ConversationInclude;

type ConversationRecord = Prisma.ConversationGetPayload<{ include: typeof CONVERSATION_INCLUDE }>;

interface ConversationAccess {
  id: string;
  listingId: string;
  tenantId: string;
  landlordId: string;
  listing: { title: string };
}

interface LastMessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  attachment_path: string | null;
  read_at: Date | null;
  created_at: Date;
}

const PREVIEW_LENGTH = 160;

function previewText(body: string): string {
  const normalized = body.replace(/\s+/g, ' ').trim();
  if (normalized.length <= PREVIEW_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, PREVIEW_LENGTH - 1)}…`;
}

function toMessageDto(message: Message): MessageDto {
  return {
    id: message.id,
    conversation_id: message.conversationId,
    sender_id: message.senderId,
    body: message.body,
    attachment_path: message.attachmentPath,
    read_at: message.readAt ? message.readAt.toISOString() : null,
    created_at: message.createdAt.toISOString(),
    is_read: message.readAt !== null,
  };
}

function toConversationDto(
  storage: StorageService,
  conversation: ConversationRecord,
  viewerId: string,
  lastMessage: LastMessageRow | null,
  unreadCount: number,
): ConversationDto {
  const tenant = toUserCard(conversation.tenant);
  const landlord = toUserCard(conversation.landlord);
  return {
    id: conversation.id,
    listing_id: conversation.listingId,
    listing: toListingSummary(storage, conversation.listing),
    tenant_id: conversation.tenantId,
    landlord_id: conversation.landlordId,
    counterpart: conversation.tenantId === viewerId ? landlord : tenant,
    last_message:
      lastMessage === null
        ? null
        : {
            id: lastMessage.id,
            body: previewText(lastMessage.body),
            sender_id: lastMessage.sender_id,
            created_at: lastMessage.created_at.toISOString(),
            has_attachment: lastMessage.attachment_path !== null,
          },
    unread_count: unreadCount,
    last_message_at: conversation.lastMessageAt ? conversation.lastMessageAt.toISOString() : null,
    created_at: conversation.createdAt.toISOString(),
  };
}

function parseDateCursor(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw invalidCursorException();
  }
  return date;
}

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {}

  async createOrGet(
    user: AuthenticatedUser,
    dto: CreateConversationDto,
    requestId?: string,
  ): Promise<{ created: boolean; conversation: ConversationDto }> {
    const listing = await this.prisma.listing.findUnique({
      where: { id: dto.listing_id },
      select: {
        ...LISTING_SUMMARY_SELECT,
        landlordId: true,
        landlord: { select: { accountStatus: true } },
      },
    });
    if (!listing) {
      throw AppException.notFound('Listing not found');
    }
    if (listing.landlordId === user.userId) {
      throw AppException.unprocessable('You cannot start a conversation on your own listing', 'SELF_CONVERSATION', [
        { field: 'listing_id', code: 'self_conversation', issue: 'The listing belongs to you' },
      ]);
    }

    const existing = await this.prisma.conversation.findUnique({
      where: {
        listingId_tenantId_landlordId: {
          listingId: listing.id,
          tenantId: user.userId,
          landlordId: listing.landlordId,
        },
      },
      include: CONVERSATION_INCLUDE,
    });
    if (existing) {
      return { created: false, conversation: await this.hydrateConversation(existing, user.userId) };
    }

    if (listing.status !== 'active' || listing.landlord.accountStatus !== 'active') {
      throw AppException.unprocessable('Listing is not accepting new conversations', 'LISTING_NOT_ACTIVE', [
        { field: 'listing_id', code: 'not_active', issue: 'Only active listings accept new conversations' },
      ]);
    }

    const firstMessageBody = dto.message !== undefined ? dto.message.trim() : null;
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        let conversation = await tx.conversation.create({
          data: { listingId: listing.id, tenantId: user.userId, landlordId: listing.landlordId },
          include: CONVERSATION_INCLUDE,
        });
        let message: Message | null = null;
        let notification: Notification | null = null;
        if (firstMessageBody !== null && firstMessageBody.length > 0) {
          message = await tx.message.create({
            data: { conversationId: conversation.id, senderId: user.userId, body: firstMessageBody },
          });
          conversation = await tx.conversation.update({
            where: { id: conversation.id },
            data: { lastMessageAt: message.createdAt },
            include: CONVERSATION_INCLUDE,
          });
          notification = await this.notifications.create(
            {
              userId: listing.landlordId,
              type: 'message_new',
              title: 'New message',
              body: previewText(firstMessageBody),
              payload: { conversation_id: conversation.id, message_id: message.id, listing_id: listing.id },
            },
            tx,
          );
        }
        await this.audit.record(
          {
            actorId: user.userId,
            action: 'conversation.created',
            resourceType: 'conversation',
            resourceId: conversation.id,
            metadata: { listing_id: listing.id, has_first_message: message !== null },
            requestId,
          },
          tx,
        );
        return { conversation, message, notification };
      });

      const lastMessage: LastMessageRow | null =
        outcome.message === null
          ? null
          : {
              id: outcome.message.id,
              conversation_id: outcome.message.conversationId,
              sender_id: outcome.message.senderId,
              body: outcome.message.body,
              attachment_path: outcome.message.attachmentPath,
              read_at: outcome.message.readAt,
              created_at: outcome.message.createdAt,
            };
      const conversationDto = toConversationDto(
        this.storage,
        outcome.conversation,
        user.userId,
        lastMessage,
        0,
      );
      if (outcome.message !== null) {
        this.realtime.messageNew(toMessageDto(outcome.message), outcome.conversation.id);
      }
      if (outcome.notification !== null) {
        this.realtime.notificationNew(outcome.notification);
      }
      return { created: true, conversation: conversationDto };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.prisma.conversation.findUnique({
          where: {
            listingId_tenantId_landlordId: {
              listingId: listing.id,
              tenantId: user.userId,
              landlordId: listing.landlordId,
            },
          },
          include: CONVERSATION_INCLUDE,
        });
        if (raced) {
          return { created: false, conversation: await this.hydrateConversation(raced, user.userId) };
        }
      }
      throw error;
    }
  }

  async list(user: AuthenticatedUser, query: ConversationsQueryDto): Promise<Paginated<ConversationDto>> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, conversationCursorSchema) : null;
    const ownership: Prisma.ConversationWhereInput = { OR: [{ tenantId: user.userId }, { landlordId: user.userId }] };
    const where: Prisma.ConversationWhereInput =
      cursor === null ? ownership : { AND: [ownership, this.buildConversationCursorWhere(cursor)] };

    const rows = await this.prisma.conversation.findMany({
      where,
      include: CONVERSATION_INCLUDE,
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const ids = page.map((row) => row.id);
    const lastMessages = await this.fetchLastMessages(ids);
    const unreadCounts = await this.fetchUnreadCounts(ids, user.userId);
    const items = page.map((conversation) =>
      toConversationDto(
        this.storage,
        conversation,
        user.userId,
        lastMessages.get(conversation.id) ?? null,
        unreadCounts.get(conversation.id) ?? 0,
      ),
    );
    const last = page.at(-1);
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ t: last.lastMessageAt ? last.lastMessageAt.toISOString() : null, i: last.id })
        : null;
    return new Paginated(items, nextCursor, { limit });
  }

  async listMessages(
    user: AuthenticatedUser,
    conversationId: string,
    query: MessagesQueryDto,
  ): Promise<Paginated<MessageDto>> {
    await this.loadParticipantConversation(conversationId, user.userId);
    const limit = query.limit ?? 50;
    if (query.after !== undefined && query.cursor !== undefined) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'after', code: 'conflict', issue: 'Provide either after or cursor, not both' },
      ]);
    }
    const cursor: MessageCursor | null =
      query.cursor !== undefined ? decodeCursor(query.cursor, messageCursorSchema) : null;
    const afterId = query.after ?? (cursor !== null && 'a' in cursor ? cursor.a : undefined);

    if (afterId !== undefined) {
      const anchor = await this.prisma.message.findFirst({
        where: { id: afterId, conversationId },
        select: { id: true, createdAt: true },
      });
      if (!anchor) {
        throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
          {
            field: query.after !== undefined ? 'after' : 'cursor',
            code: 'invalid_after',
            issue: 'The reference message does not belong to this conversation',
          },
        ]);
      }
      const rows = await this.prisma.message.findMany({
        where: {
          conversationId,
          OR: [
            { createdAt: { gt: anchor.createdAt } },
            { AND: [{ createdAt: anchor.createdAt }, { id: { gt: anchor.id } }] },
          ],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor = rows.length > limit && last ? encodeCursor({ a: last.id }) : null;
      return new Paginated(
        page.map(toMessageDto),
        nextCursor,
        { limit, direction: 'asc' },
      );
    }

    const filters: Prisma.MessageWhereInput[] = [{ conversationId }];
    if (cursor !== null && 't' in cursor) {
      const anchorDate = parseDateCursor(cursor.t);
      filters.push({
        OR: [
          { createdAt: { lt: anchorDate } },
          { AND: [{ createdAt: anchorDate }, { id: { lt: cursor.i } }] },
        ],
      });
    }
    const rows = await this.prisma.message.findMany({
      where: { AND: filters },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > limit && last ? encodeCursor({ t: last.createdAt.toISOString(), i: last.id }) : null;
    return new Paginated(
      page.map(toMessageDto),
      nextCursor,
      { limit, direction: 'desc' },
    );
  }

  async sendMessage(
    user: AuthenticatedUser,
    conversationId: string,
    dto: SendMessageDto,
  ): Promise<MessageDto> {
    const conversation = await this.loadParticipantConversation(conversationId, user.userId);
    const body = dto.body.trim();
    const recipientId = conversation.tenantId === user.userId ? conversation.landlordId : conversation.tenantId;

    const outcome = await this.prisma.$transaction(async (tx) => {
      const message = await tx.message.create({
        data: { conversationId, senderId: user.userId, body },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: message.createdAt },
      });
      const notification = await this.notifications.create(
        {
          userId: recipientId,
          type: 'message_new',
          title: 'New message',
          body: previewText(body),
          payload: { conversation_id: conversationId, message_id: message.id, listing_id: conversation.listingId },
        },
        tx,
      );
      return { message, notification };
    });

    const messageDto = toMessageDto(outcome.message);
    this.realtime.messageNew(messageDto, conversationId);
    if (outcome.notification !== null) {
      this.realtime.notificationNew(outcome.notification);
    }
    return messageDto;
  }

  async markRead(
    user: AuthenticatedUser,
    conversationId: string,
    dto?: MarkReadDto,
  ): Promise<MessageReadResponseDto> {
    await this.loadParticipantConversation(conversationId, user.userId);
    const now = new Date();
    const filters: Prisma.MessageWhereInput[] = [
      { conversationId },
      { senderId: { not: user.userId } },
      { readAt: null },
    ];
    if (dto?.message_id !== undefined) {
      const anchor = await this.prisma.message.findFirst({
        where: { id: dto.message_id, conversationId },
        select: { id: true, createdAt: true },
      });
      if (!anchor) {
        throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
          {
            field: 'message_id',
            code: 'invalid_message',
            issue: 'The reference message does not belong to this conversation',
          },
        ]);
      }
      filters.push({
        OR: [
          { createdAt: { lt: anchor.createdAt } },
          { AND: [{ createdAt: anchor.createdAt }, { id: { lte: anchor.id } }] },
        ],
      });
    }
    await this.prisma.message.updateMany({ where: { AND: filters }, data: { readAt: now } });
    const unread = await this.prisma.message.count({
      where: { conversationId, senderId: { not: user.userId }, readAt: null },
    });
    this.realtime.messageRead({
      conversation_id: conversationId,
      reader_id: user.userId,
      up_to_message_id: dto?.message_id ?? null,
      read_at: now.toISOString(),
    });
    return { unread_count: unread };
  }

  private async hydrateConversation(conversation: ConversationRecord, viewerId: string): Promise<ConversationDto> {
    const lastMessages = await this.fetchLastMessages([conversation.id]);
    const unreadCounts = await this.fetchUnreadCounts([conversation.id], viewerId);
    return toConversationDto(
      this.storage,
      conversation,
      viewerId,
      lastMessages.get(conversation.id) ?? null,
      unreadCounts.get(conversation.id) ?? 0,
    );
  }

  private async loadParticipantConversation(conversationId: string, userId: string): Promise<ConversationAccess> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        listingId: true,
        tenantId: true,
        landlordId: true,
        listing: { select: { title: true } },
      },
    });
    if (!conversation || (conversation.tenantId !== userId && conversation.landlordId !== userId)) {
      throw AppException.notFound('Conversation not found');
    }
    return conversation;
  }

  private buildConversationCursorWhere(cursor: { t: string | null; i: string }): Prisma.ConversationWhereInput {
    if (cursor.t === null) {
      return { lastMessageAt: null, id: { lt: cursor.i } };
    }
    const anchor = parseDateCursor(cursor.t);
    return {
      OR: [
        { lastMessageAt: { lt: anchor } },
        { AND: [{ lastMessageAt: anchor }, { id: { lt: cursor.i } }] },
        { lastMessageAt: null },
      ],
    };
  }

  private async fetchLastMessages(ids: string[]): Promise<Map<string, LastMessageRow>> {
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.$queryRaw<LastMessageRow[]>(
      Prisma.sql`
        SELECT DISTINCT ON (m.conversation_id)
          m.id, m.conversation_id, m.sender_id, m.body, m.attachment_path, m.read_at, m.created_at
        FROM messages m
        WHERE m.conversation_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
        ORDER BY m.conversation_id, m.created_at DESC, m.id DESC
      `,
    );
    return new Map(rows.map((row) => [row.conversation_id, row]));
  }

  private async fetchUnreadCounts(ids: string[], viewerId: string): Promise<Map<string, number>> {
    if (ids.length === 0) {
      return new Map();
    }
    const grouped = await this.prisma.message.groupBy({
      by: ['conversationId'],
      where: { conversationId: { in: ids }, senderId: { not: viewerId }, readAt: null },
      _count: { _all: true },
    });
    return new Map(grouped.map((row) => [row.conversationId, row._count._all]));
  }
}
