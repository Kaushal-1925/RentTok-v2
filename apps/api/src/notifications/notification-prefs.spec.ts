import {
  applyNotificationPreferencePatch,
  isInAppEnabled,
  isNotificationType,
  isPushEnabled,
  resolveNotificationPreferences,
} from './notification-prefs';

describe('notification preferences', () => {
  it('defaults every known type to in-app and push enabled', () => {
    const view = resolveNotificationPreferences(undefined);
    expect(view.defaults).toEqual({ in_app: true, push: true });
    expect(view.types.visit_created).toEqual({ in_app: true, push: true });
    expect(view.types.application_created).toEqual({ in_app: true, push: true });
    expect(view.types.message_new).toEqual({ in_app: true, push: true });
    expect(Object.keys(view.types)).toHaveLength(10);
  });

  it('resolves partial overrides and ignores unknown/invalid entries', () => {
    const view = resolveNotificationPreferences({
      visit_updated: { in_app: false },
      message_new: { push: false, in_app: 'yes' },
      unknown_type: { in_app: false },
      broken: true,
    });
    expect(view.types.visit_updated).toEqual({ in_app: false, push: true });
    expect(view.types.message_new).toEqual({ in_app: true, push: false });
    expect(view.types.application_updated).toEqual({ in_app: true, push: true });
  });

  it('reports in-app suppression only for explicit false', () => {
    expect(isInAppEnabled({}, 'visit_created')).toBe(true);
    expect(isInAppEnabled({ visit_created: { in_app: false } }, 'visit_created')).toBe(false);
    expect(isInAppEnabled({ visit_created: { push: false } }, 'visit_created')).toBe(true);
    expect(isInAppEnabled({ visit_created: { in_app: 0 } }, 'visit_created')).toBe(true);
    expect(isInAppEnabled(null, 'application_updated')).toBe(true);
  });

  it('reports push suppression only for explicit false', () => {
    expect(isPushEnabled({}, 'message_new')).toBe(true);
    expect(isPushEnabled({ message_new: { push: false } }, 'message_new')).toBe(false);
    expect(isPushEnabled({ message_new: { in_app: false } }, 'message_new')).toBe(true);
    expect(isPushEnabled({ message_new: { push: 0 } }, 'message_new')).toBe(true);
    expect(isPushEnabled(undefined, 'application_created')).toBe(true);
  });

  it('recognizes only known notification types', () => {
    expect(isNotificationType('message_new')).toBe(true);
    expect(isNotificationType('unknown_type')).toBe(false);
  });

  it('merges partial patches over stored preferences and defaults', () => {
    const merged = applyNotificationPreferencePatch(
      {
        message_new: { in_app: false, push: true },
        visit_created: { push: false },
        unknown_type: { in_app: false },
      },
      {
        message_new: { push: false },
        application_created: { in_app: false },
      },
    );
    expect(merged.message_new).toEqual({ in_app: false, push: false });
    expect(merged.visit_created).toEqual({ in_app: true, push: false });
    expect(merged.application_created).toEqual({ in_app: false, push: true });
    expect(merged.unknown_type).toBeUndefined();
    expect(merged.tenancy_updated).toBeUndefined();
  });
});
