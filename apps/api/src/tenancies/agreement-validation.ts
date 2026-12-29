export const AGREEMENT_DOCUMENT_BUCKET = 'agreement-documents' as const;
export const MAX_AGREEMENT_BYTES = 15 * 1024 * 1024;
export const AGREEMENT_SIGNED_URL_TTL_SECONDS = 300;

const PDF_SIGNATURE = '%PDF-';

/** Sniffs the PDF header from magic bytes; the client-supplied MIME type is never trusted. */
export function isPdf(buffer: Buffer): boolean {
  return buffer.length >= PDF_SIGNATURE.length && buffer.subarray(0, PDF_SIGNATURE.length).toString('ascii') === PDF_SIGNATURE;
}

/** Storage object key for a tenancy agreement: `{tenancyId}/{documentId}.pdf`. */
export function agreementDocumentPath(tenancyId: string, documentId: string): string {
  return `${tenancyId}/${documentId}.pdf`;
}
