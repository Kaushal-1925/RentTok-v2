import type { StorageBucket } from './storage.constants';

export interface PutObjectInput {
  bucket: StorageBucket;
  path: string;
  body: Buffer;
  contentType: string;
  cacheControl?: string;
}

/**
 * Storage backend contract. The local driver serves public objects and verifies signed
 * downloads inside the API; the Supabase driver delegates both to the Storage service.
 */
export interface StorageDriver {
  putObject(input: PutObjectInput): Promise<void>;
  deleteObject(bucket: StorageBucket, path: string): Promise<void>;
  /** Returns the object bytes, or null when the object does not exist / cannot be served locally. */
  readObject?(bucket: StorageBucket, path: string): Promise<Buffer | null>;
  publicUrl(bucket: StorageBucket, path: string): string;
  signedUrl(bucket: StorageBucket, path: string, ttlSeconds: number): string;
  verifySignedRequest?(bucket: StorageBucket, path: string, expires: number, signature: string): boolean;
}
