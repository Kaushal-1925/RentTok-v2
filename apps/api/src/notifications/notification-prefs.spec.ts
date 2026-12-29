import { isInAppEnabled, resolveNotificationPreferences } from './notification-prefs';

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
});
