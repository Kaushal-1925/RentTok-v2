import type { UserRole } from '@prisma/client';

/** Public-facing role label: admin accounts are not exposed, `both` is advertised as landlord-capable. */
export function publicRoleLabel(role: UserRole): 'landlord' | 'tenant' | '' {
  switch (role) {
    case 'landlord':
    case 'both':
      return 'landlord';
    case 'tenant':
      return 'tenant';
    case 'admin':
      return '';
  }
}

export function normalizeOptionalBio(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}
