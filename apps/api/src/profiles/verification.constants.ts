import { VerificationDocumentType } from '@prisma/client';

export const VERIFICATION_DOCUMENT_BUCKET = 'verification-documents' as const;
export const VERIFICATION_SIGNED_URL_TTL_SECONDS = 300;
export const VERIFICATION_DOCUMENT_TYPES = Object.values(VerificationDocumentType);
export const VERIFICATION_DECISIONS = ['verified', 'rejected'] as const;
export type VerificationDecision = (typeof VERIFICATION_DECISIONS)[number];
