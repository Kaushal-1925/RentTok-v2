export const NOTIFICATION_TYPES = [
  'application_created',
  'application_updated',
  'visit_created',
  'visit_updated',
  'message_new',
  'tenancy_updated',
  'rent_record_updated',
  'listing_moderated',
  'report_updated',
  'account_action',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface NotificationTypePreference {
  in_app: boolean;
  push: boolean;
}

export type NotificationTypePreferencePatch = Partial<NotificationTypePreference>;

export interface NotificationPreferencesView {
  defaults: NotificationTypePreference;
  types: Record<NotificationType, NotificationTypePreference>;
}

export const DEFAULT_NOTIFICATION_PREFERENCE: NotificationTypePreference = { in_app: true, push: true };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveTypePreference(raw: unknown): NotificationTypePreference {
  if (!isRecord(raw)) {
    return { ...DEFAULT_NOTIFICATION_PREFERENCE };
  }
  return {
    in_app: typeof raw.in_app === 'boolean' ? raw.in_app : DEFAULT_NOTIFICATION_PREFERENCE.in_app,
    push: typeof raw.push === 'boolean' ? raw.push : DEFAULT_NOTIFICATION_PREFERENCE.push,
  };
}

/** Expands stored per-type preferences with defaults for every known notification type. */
export function resolveNotificationPreferences(stored: unknown): NotificationPreferencesView {
  const source = isRecord(stored) ? stored : {};
  const entries = NOTIFICATION_TYPES.map(
    (type): [NotificationType, NotificationTypePreference] => [type, resolveTypePreference(source[type])],
  );
  return {
    defaults: { ...DEFAULT_NOTIFICATION_PREFERENCE },
    types: Object.fromEntries(entries) as Record<NotificationType, NotificationTypePreference>,
  };
}

/** In-app notifications default to enabled; only an explicit `{ in_app: false }` suppresses the row. */
export function isInAppEnabled(stored: unknown, type: NotificationType): boolean {
  return resolveNotificationPreferences(stored).types[type].in_app;
}

/** Push notifications default to enabled; only an explicit `{ push: false }` suppresses dispatch. */
export function isPushEnabled(stored: unknown, type: NotificationType): boolean {
  return resolveNotificationPreferences(stored).types[type].push;
}

export function isNotificationType(value: string): value is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

/**
 * Merges a validated per-type preference patch over the stored raw preferences.
 * Existing flags for a type are preserved when the patch only mentions the other delivery channel.
 */
export function applyNotificationPreferencePatch(
  stored: unknown,
  patch: Partial<Record<NotificationType, NotificationTypePreferencePatch>>,
): Record<string, NotificationTypePreference> {
  const source = isRecord(stored) ? stored : {};
  const merged: Record<string, NotificationTypePreference> = {};
  for (const [type, raw] of Object.entries(source)) {
    if (isNotificationType(type)) {
      merged[type] = resolveTypePreference(raw);
    }
  }
  for (const type of NOTIFICATION_TYPES) {
    const change = patch[type];
    if (change === undefined) {
      continue;
    }
    const current = merged[type] ?? { ...DEFAULT_NOTIFICATION_PREFERENCE };
    merged[type] = {
      in_app: change.in_app ?? current.in_app,
      push: change.push ?? current.push,
    };
  }
  return merged;
}
