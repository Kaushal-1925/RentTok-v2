export type SupportedDocumentExtension = 'pdf' | 'jpg' | 'png';

export interface DetectedDocument {
  extension: SupportedDocumentExtension;
  contentType: string;
}

export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;

function startsWith(buffer: Buffer, bytes: readonly number[]): boolean {
  return buffer.length >= bytes.length && bytes.every((byte, index) => buffer[index] === byte);
}

const PDF_SIGNATURE = Buffer.from('%PDF-', 'ascii');
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;

/**
 * Sniffs a private PDF/JPG/PNG document from magic bytes; the client-supplied MIME type and
 * filename extension are never trusted.
 */
export function detectPdfJpgPng(buffer: Buffer): DetectedDocument | null {
  if (buffer.length >= PDF_SIGNATURE.length && buffer.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE)) {
    return { extension: 'pdf', contentType: 'application/pdf' };
  }
  if (startsWith(buffer, PNG_SIGNATURE)) {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (startsWith(buffer, JPEG_SIGNATURE)) {
    return { extension: 'jpg', contentType: 'image/jpeg' };
  }
  return null;
}
