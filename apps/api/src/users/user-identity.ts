import { fromGotruePhone } from '../common/phone';
import type { JwtClaims } from '../common/auth/jwt-claims';

export function normalizeEmail(raw: string | undefined | null): string {
  return (raw ?? '').trim().toLowerCase();
}

function titleCaseLocalPart(localPart: string): string {
  const words = localPart
    .split(/[._-]+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0);
  if (words.length === 0) {
    return 'Rentok user';
  }
  return words
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(' ')
    .slice(0, 120);
}

/** Display name for JIT-provisioned accounts: GoTrue `user_metadata.full_name`, else email local part. */
export function fullNameFromClaims(claims: JwtClaims, email: string): string {
  const metadata = claims.user_metadata;
  const candidate = metadata && typeof metadata === 'object' ? metadata.full_name : undefined;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (trimmed.length >= 2) {
      return trimmed.slice(0, 120);
    }
  }
  const localPart = email.split('@')[0] ?? '';
  const derived = titleCaseLocalPart(localPart);
  return derived.length >= 2 ? derived : 'Rentok user';
}

export function phoneFromClaims(phone: unknown): string | null {
  return fromGotruePhone(phone);
}
