import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { isSafeStoragePath, type StorageBucket } from './storage.constants';
import type { PutObjectInput, StorageDriver } from './storage-driver.interface';

export interface LocalStorageDriverOptions {
  rootDir: string;
  publicBaseUrl: string;
  signingSecret: string;
}

/**
 * Disk-backed driver for local development and tests.
 *
 * Layout: `<rootDir>/<bucket>/<object path>`. Public objects are served by `FilesController`
 * from `/files/public/:bucket/*`; private objects are only exposed through HMAC-signed URLs
 * (`/files/signed/:bucket/*?expires=...&signature=...`).
 */
export class LocalStorageDriver implements StorageDriver {
  private readonly root: string;
  private readonly publicBaseUrl: string;
  private readonly signingSecret: string;

  constructor(options: LocalStorageDriverOptions) {
    this.root = resolve(process.cwd(), options.rootDir);
    this.publicBaseUrl = options.publicBaseUrl.replace(/\/+$/, '');
    this.signingSecret = options.signingSecret;
  }

  async putObject(input: PutObjectInput): Promise<void> {
    const filePath = this.resolveObjectPath(input.bucket, input.path);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, input.body);
  }

  async deleteObject(bucket: StorageBucket, path: string): Promise<void> {
    const filePath = this.resolveObjectPath(bucket, path);
    try {
      await unlink(filePath);
    } catch (error) {
      if (isNotFound(error)) {
        return;
      }
      throw error;
    }
  }

  async readObject(bucket: StorageBucket, path: string): Promise<Buffer | null> {
    if (!isSafeStoragePath(path)) {
      return null;
    }
    const filePath = this.resolveObjectPath(bucket, path);
    try {
      return await readFile(filePath);
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  publicUrl(bucket: StorageBucket, path: string): string {
    return `${this.publicBaseUrl}/${bucket}/${path}`;
  }

  signedUrl(bucket: StorageBucket, path: string, ttlSeconds: number): string {
    const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
    const signature = this.sign(bucket, path, expires);
    return `${this.signedBaseUrl()}/${bucket}/${path}?expires=${expires}&signature=${signature}`;
  }

  verifySignedRequest(bucket: StorageBucket, path: string, expires: number, signature: string): boolean {
    if (!Number.isInteger(expires) || !isSafeStoragePath(path)) {
      return false;
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (expires < nowSeconds) {
      return false;
    }
    const expected = Buffer.from(this.sign(bucket, path, expires), 'utf8');
    const supplied = Buffer.from(signature, 'utf8');
    return expected.length === supplied.length && timingSafeEqual(expected, supplied);
  }

  /** Absolute path of an object, rejecting traversal outside `<root>/<bucket>/`. */
  private resolveObjectPath(bucket: StorageBucket, path: string): string {
    if (!isSafeStoragePath(path)) {
      throw new Error('Unsafe storage object path');
    }
    const bucketRoot = resolve(this.root, bucket);
    const filePath = resolve(bucketRoot, ...path.split('/'));
    if (!filePath.startsWith(bucketRoot + sep)) {
      throw new Error('Unsafe storage object path');
    }
    return filePath;
  }

  private sign(bucket: StorageBucket, path: string, expires: number): string {
    return createHmac('sha256', this.signingSecret).update(`${bucket}/${path}:${expires}`).digest('base64url');
  }

  private signedBaseUrl(): string {
    return this.publicBaseUrl.endsWith('/public')
      ? `${this.publicBaseUrl.slice(0, -'/public'.length)}/signed`
      : `${this.publicBaseUrl}/signed`;
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
