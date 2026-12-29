import { fromGotruePhone, normalizeIndiaPhone, toGotruePhone } from './phone';

describe('phone helpers', () => {
  it.each([
    ['+919812345678', '+919812345678'],
    ['+91 98123 45678', '+919812345678'],
    ['+91-98123-45678', '+919812345678'],
    ['919812345678', '+919812345678'],
    ['09812345678', '+919812345678'],
    ['9812345678', '+919812345678'],
    [' 98765 43210 ', '+919876543210'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeIndiaPhone(input)).toBe(expected);
  });

  it.each(['12345', '+14155550123', '5812345678', '+91981234567', '+9198123456789', 'abc', ''])(
    'rejects invalid input %s',
    (input) => {
      expect(normalizeIndiaPhone(input)).toBeUndefined();
    },
  );

  it('converts between E.164 and GoTrue digit form', () => {
    expect(toGotruePhone('+919812345678')).toBe('919812345678');
    expect(fromGotruePhone('919812345678')).toBe('+919812345678');
    expect(fromGotruePhone('+919812345678')).toBe('+919812345678');
    expect(fromGotruePhone('')).toBeNull();
    expect(fromGotruePhone(undefined)).toBeNull();
    expect(fromGotruePhone('12345')).toBeNull();
  });
});
