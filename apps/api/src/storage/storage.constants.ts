export const STORAGE_BUCKETS = [
  'listing-photos',
  'avatars',
  'chat-attachments',
  'agreement-documents',
  'rent-receipts',
  'verification-documents',
] as const;

export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

/** Buckets served through the unauthenticated `/files/public/:bucket/*` route. */
export const PUBLIC_STORAGE_BUCKETS: readonly StorageBucket[] = ['listing-photos', 'avatars'];

export function isStorageBucket(bucket: string): bucket is StorageBucket {
  return (STORAGE_BUCKETS as readonly string[]).includes(bucket);
}

export function isPublicStorageBucket(bucket: string): bucket is StorageBucket {
  return (PUBLIC_STORAGE_BUCKETS as readonly string[]).includes(bucket);
}

const PATH_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;

/** Rejects traversal segments and characters that are unsafe in object keys and file paths. */
export function isSafeStoragePath(path: string): boolean {
  if (path.length === 0 || path.length > 512) {
    return false;
  }
  return path
    .split('/')
    .every(
      (segment) =>
        segment !== '' &&
        segment !== '.' &&
        segment !== '..' &&
        PATH_SEGMENT_PATTERN.test(segment),
    );
}

const CONTENT_TYPES: Record<string, string> = {
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  pdf: 'application/pdf',
};

/** Content type derived from the object key extension (objects are written with fixed extensions). */
export function contentTypeForStoragePath(path: string): string {
  const dot = path.lastIndexOf('.');
  if (dot < 0 || dot === path.length - 1) {
    return 'application/octet-stream';
  }
  return CONTENT_TYPES[path.slice(dot + 1).toLowerCase()] ?? 'application/octet-stream';
}
