import { asPayloadRecord, buildPushData, type PushJobData } from './push.types';

describe('push payload mapping', () => {
  const base: PushJobData = {
    notification_id: '11111111-1111-4111-8111-111111111111',
    user_id: '22222222-2222-4222-8222-222222222222',
    type: 'message_new',
    title: 'New message',
    body: 'Hello',
    payload: null,
  };

  it('flattens payload fields into FCM data strings', () => {
    const data = buildPushData({
      ...base,
      payload: { conversation_id: 'conv-1', unread: 2, active: true, nested: { a: 1 }, missing: null },
    });
    expect(data).toEqual({
      conversation_id: 'conv-1',
      unread: '2',
      active: 'true',
      nested: '{"a":1}',
      type: 'message_new',
      notification_id: base.notification_id,
    });
  });

  it('always includes notification type and id even without a payload', () => {
    expect(buildPushData(base)).toEqual({
      type: 'message_new',
      notification_id: base.notification_id,
    });
  });

  it('returns object payloads only', () => {
    expect(asPayloadRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asPayloadRecord(null)).toBeNull();
    expect(asPayloadRecord(['a'])).toBeNull();
    expect(asPayloadRecord('text')).toBeNull();
  });
});
