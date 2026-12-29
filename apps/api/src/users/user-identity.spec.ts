import type { JwtClaims } from '../common/auth/jwt-claims';
import { fullNameFromClaims, normalizeEmail, phoneFromClaims } from './user-identity';

function claims(overrides: Partial<JwtClaims> = {}): JwtClaims {
  return { sub: '00000000-0000-4000-8000-000000000099', ...overrides };
}

describe('user identity helpers', () => {
  it('normalizes emails', () => {
    expect(normalizeEmail('  Asha.Tenant@Example.COM ')).toBe('asha.tenant@example.com');
    expect(normalizeEmail(undefined)).toBe('');
    expect(normalizeEmail(null)).toBe('');
  });

  it('prefers user_metadata.full_name when present and valid', () => {
    expect(fullNameFromClaims(claims({ user_metadata: { full_name: '  Asha Sharma  ' } }), 'asha@example.com')).toBe(
      'Asha Sharma',
    );
    expect(fullNameFromClaims(claims({ user_metadata: { full_name: 'A' } }), 'asha@example.com')).toBe('Asha');
    expect(fullNameFromClaims(claims({ user_metadata: { full_name: 42 } }), 'ravi.kumar@example.com')).toBe(
      'Ravi Kumar',
    );
  });

  it('derives a display name from the email local part as a fallback', () => {
    expect(fullNameFromClaims(claims(), 'ravi_kumar.99@example.com')).toBe('Ravi Kumar 99');
    expect(fullNameFromClaims(claims(), 'x@example.com')).toBe('Rentok user');
    expect(fullNameFromClaims(claims({ user_metadata: { full_name: 'x'.repeat(200) } }), 'a@b.c')).toHaveLength(120);
  });

  it('converts GoTrue phone claims to E.164 only when valid', () => {
    expect(phoneFromClaims('919812345678')).toBe('+919812345678');
    expect(phoneFromClaims('')).toBeNull();
    expect(phoneFromClaims(undefined)).toBeNull();
    expect(phoneFromClaims('+14155550123')).toBeNull();
  });
});
