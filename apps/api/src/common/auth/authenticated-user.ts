import type { UserRole } from '@prisma/client';

/** Authenticated caller resolved from a verified Supabase access token and the `users` row. */
export interface AuthenticatedUser {
  userId: string;
  authUserId: string;
  role: UserRole;
  email: string;
  phone: string | null;
}

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  id?: string;
  user?: AuthenticatedUser;
}

export function extractBearerToken(header: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) {
    return undefined;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1];
}
