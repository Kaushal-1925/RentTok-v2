import { Injectable } from '@nestjs/common';
import { Prisma, type Notification } from '@prisma/client';
import { isInAppEnabled, type NotificationType } from './notification-prefs';

export interface CreateNotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  payload?: Record<string, unknown>;
}

/**
 * Persistence for in-app notifications. Phase 4 only persists rows inside the caller's transaction;
 * REST read endpoints, Socket.IO delivery and FCM push dispatch arrive in Phase 6.
 */
@Injectable()
export class NotificationsService {
  /**
   * Creates a notification row within the caller's transaction unless the recipient disabled
   * in-app delivery for this type. Returns null when suppressed.
   */
  async create(input: CreateNotificationInput, tx: Prisma.TransactionClient): Promise<Notification | null> {
    const preference = await tx.notificationPreference.findUnique({
      where: { userId: input.userId },
      select: { prefs: true },
    });
    if (!isInAppEnabled(preference?.prefs, input.type)) {
      return null;
    }
    return tx.notification.create({
      data: {
        userId: input.userId,
        type: input.type,
        title: input.title,
        body: input.body,
        ...(input.payload !== undefined ? { payload: input.payload as Prisma.InputJsonValue } : {}),
      },
    });
  }
}
