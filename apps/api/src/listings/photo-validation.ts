export const MAX_LISTING_PHOTOS = 15;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const LISTING_PHOTO_BUCKET = 'listing-photos' as const;

export type DetectedImageType = 'jpeg' | 'png' | 'webp';
export type PhotoVariant = 'full' | 'medium' | 'thumb';

export const PHOTO_VARIANT_KEYS: readonly PhotoVariant[] = ['full', 'medium', 'thumb'];

export interface PhotoVariantSpec {
  maxWidth: number;
  quality: number;
}

export const PHOTO_VARIANTS: Record<PhotoVariant, PhotoVariantSpec> = {
  full: { maxWidth: 1600, quality: 82 },
  medium: { maxWidth: 800, quality: 78 },
  thumb: { maxWidth: 400, quality: 72 },
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Sniffs the image container from magic bytes; the client-supplied MIME type is never trusted. */
export function detectImageType(buffer: Buffer): DetectedImageType | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }
  if (buffer.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, index) => buffer[index] === byte)) {
    return 'png';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/** `listingId/photoId.webp` -> `listingId/photoId_medium.webp` (full variant is the stored key). */
export function variantPath(storagePath: string, variant: PhotoVariant): string {
  if (variant === 'full') {
    return storagePath;
  }
  const suffix = variant === 'medium' ? '_medium' : '_thumb';
  const dot = storagePath.lastIndexOf('.');
  if (dot < 0) {
    return `${storagePath}${suffix}`;
  }
  return `${storagePath.slice(0, dot)}${suffix}${storagePath.slice(dot)}`;
}

export function listingPhotoPaths(
  listingId: string,
  photoId: string,
): Record<PhotoVariant, string> {
  const full = `${listingId}/${photoId}.webp`;
  return {
    full,
    medium: variantPath(full, 'medium'),
    thumb: variantPath(full, 'thumb'),
  };
}
