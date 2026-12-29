import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../common/config/app-config.service';
import { LocalStorageDriver } from './local-storage.driver';
import type { StorageDriver, PutObjectInput } from './storage-driver.interface';
import { isPublicStorageBucket, type StorageBucket } from './storage.constants';
import { SupabaseStorageDriver } from './supabase-storage.driver';

/** Facade over the configured storage driver (`local` disk or `supabase` Storage). */
@Injectable()
export class StorageService {
  private readonly localDriver: LocalStorageDriver | null = null;
  private readonly supabaseDriver: SupabaseStorageDriver | null = null;
  private readonly driver: StorageDriver;

  constructor(config: AppConfigService) {
    if (config.storageDriver === 'supabase') {
      const supabaseUrl = config.supabaseUrl;
      const serviceRoleKey = config.supabaseServiceRoleKey;
      if (!supabaseUrl || !serviceRoleKey) {
        throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when STORAGE_DRIVER=supabase');
      }
      this.supabaseDriver = new SupabaseStorageDriver({ supabaseUrl, serviceRoleKey });
      this.driver = this.supabaseDriver;
    } else {
      this.localDriver = new LocalStorageDriver({
        rootDir: config.storageLocalDir,
        publicBaseUrl: config.storagePublicBaseUrl,
        signingSecret: config.storageSigningSecret,
      });
      this.driver = this.localDriver;
    }
  }

  /** True when the API serves object bytes itself (`/files/public`, `/files/signed`). */
  get servesFilesLocally(): boolean {
    return this.localDriver !== null;
  }

  isPublicBucket(bucket: string): boolean {
    return isPublicStorageBucket(bucket);
  }

  putObject(input: PutObjectInput): Promise<void> {
    return this.driver.putObject(input);
  }

  deleteObject(bucket: StorageBucket, path: string): Promise<void> {
    return this.driver.deleteObject(bucket, path);
  }

  readObject(bucket: StorageBucket, path: string): Promise<Buffer | null> {
    return this.driver.readObject ? this.driver.readObject(bucket, path) : Promise.resolve(null);
  }

  publicUrl(bucket: StorageBucket, path: string): string {
    return this.driver.publicUrl(bucket, path);
  }

  signedUrl(bucket: StorageBucket, path: string, ttlSeconds: number): Promise<string> {
    if (this.supabaseDriver) {
      return this.supabaseDriver.createSignedUrl(bucket, path, ttlSeconds);
    }
    return Promise.resolve(this.driver.signedUrl(bucket, path, ttlSeconds));
  }

  verifySignedRequest(bucket: StorageBucket, path: string, expires: number, signature: string): boolean {
    return this.driver.verifySignedRequest ? this.driver.verifySignedRequest(bucket, path, expires, signature) : false;
  }
}
