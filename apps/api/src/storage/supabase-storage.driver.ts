import { isSafeStoragePath, type StorageBucket } from './storage.constants';
import type { PutObjectInput, StorageDriver } from './storage-driver.interface';

export interface SupabaseStorageDriverOptions {
  supabaseUrl: string;
  serviceRoleKey: string;
}

/**
 * Supabase Storage driver (hosted environments). Objects are written with the service role;
 * public URLs and signed URLs are delegated to Supabase Storage. The API does not proxy
 * file bytes when this driver is active.
 */
export class SupabaseStorageDriver implements StorageDriver {
  private readonly supabaseUrl: string;
  private readonly serviceRoleKey: string;

  constructor(options: SupabaseStorageDriverOptions) {
    this.supabaseUrl = options.supabaseUrl.replace(/\/+$/, '');
    this.serviceRoleKey = options.serviceRoleKey;
  }

  async putObject(input: PutObjectInput): Promise<void> {
    const response = await fetch(this.objectUrl(input.bucket, input.path), {
      method: 'POST',
      headers: {
        ...this.authHeaders(),
        'content-type': input.contentType,
        'cache-control': input.cacheControl ?? 'max-age=3600',
        'x-upsert': 'true',
      },
      body: new Uint8Array(input.body),
    });
    if (!response.ok) {
      throw new Error(`Supabase Storage upload failed (${response.status})`);
    }
  }

  async deleteObject(bucket: StorageBucket, path: string): Promise<void> {
    const response = await fetch(this.objectUrl(bucket, path), {
      method: 'DELETE',
      headers: this.authHeaders(),
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(`Supabase Storage delete failed (${response.status})`);
    }
  }

  publicUrl(bucket: StorageBucket, path: string): string {
    return `${this.supabaseUrl}/storage/v1/object/public/${bucket}/${encodeObjectPath(path)}`;
  }

  signedUrl(bucket: StorageBucket, path: string, ttlSeconds: number): string {
    throw new Error(`Supabase Storage signed URL must be created asynchronously (${bucket}/${path}, ${ttlSeconds}s)`);
  }

  /** Async variant used by `StorageService.signedUrl` when the Supabase driver is active. */
  async createSignedUrl(bucket: StorageBucket, path: string, ttlSeconds: number): Promise<string> {
    const response = await fetch(`${this.supabaseUrl}/storage/v1/object/sign/${bucket}/${encodeObjectPath(path)}`, {
      method: 'POST',
      headers: { ...this.authHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ expiresIn: ttlSeconds }),
    });
    if (!response.ok) {
      throw new Error(`Supabase Storage sign failed (${response.status})`);
    }
    const payload = (await response.json()) as { signedURL?: unknown };
    if (typeof payload.signedURL !== 'string') {
      throw new Error('Supabase Storage sign response did not include signedURL');
    }
    const signed = payload.signedURL.startsWith('/') ? payload.signedURL : `/${payload.signedURL}`;
    return `${this.supabaseUrl}/storage/v1${signed}`;
  }

  private objectUrl(bucket: StorageBucket, path: string): string {
    if (!isSafeStoragePath(path)) {
      throw new Error('Unsafe storage object path');
    }
    return `${this.supabaseUrl}/storage/v1/object/${bucket}/${encodeObjectPath(path)}`;
  }

  private authHeaders(): Record<string, string> {
    return { authorization: `Bearer ${this.serviceRoleKey}`, apikey: this.serviceRoleKey };
  }
}

function encodeObjectPath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}
