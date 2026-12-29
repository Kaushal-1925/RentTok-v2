import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { AppException, RawResponse } from '../common/http';
import { Public } from '../common/auth';
import { StorageService } from './storage.service';
import {
  contentTypeForStoragePath,
  isPublicStorageBucket,
  isSafeStoragePath,
  isStorageBucket,
  type StorageBucket,
} from './storage.constants';

interface FileResponseLike {
  setHeader(name: string, value: string): unknown;
  status(code: number): { send(body: Buffer): unknown };
}

function joinWildcardPath(raw: string | string[] | undefined): string {
  if (Array.isArray(raw)) {
    return raw.join('/');
  }
  return raw ?? '';
}

/** Serves locally stored bucket objects (public buckets and HMAC-signed private downloads). */
@Public()
@ApiExcludeController()
@Controller('files')
export class FilesController {
  constructor(private readonly storage: StorageService) {}

  @Get('public/:bucket/*path')
  @RawResponse()
  getPublicObject(
    @Param('bucket') bucket: string,
    @Param('path') path: string | string[] | undefined,
    @Res() response: FileResponseLike,
  ): Promise<void> {
    const objectPath = joinWildcardPath(path);
    if (!isPublicStorageBucket(bucket)) {
      throw AppException.notFound('File not found');
    }
    return this.sendObject(response, bucket, objectPath, 'public, max-age=86400');
  }

  @Get('signed/:bucket/*path')
  @RawResponse()
  getSignedObject(
    @Param('bucket') bucket: string,
    @Param('path') path: string | string[] | undefined,
    @Query('expires') expires: unknown,
    @Query('signature') signature: unknown,
    @Res() response: FileResponseLike,
  ): Promise<void> {
    const objectPath = joinWildcardPath(path);
    const expiresAt = typeof expires === 'string' ? Number(expires) : Number.NaN;
    if (
      !isStorageBucket(bucket) ||
      !isSafeStoragePath(objectPath) ||
      typeof signature !== 'string' ||
      !Number.isInteger(expiresAt) ||
      !this.storage.verifySignedRequest(bucket, objectPath, expiresAt, signature)
    ) {
      throw new AppException('FORBIDDEN', 'Invalid or expired download link', 403);
    }
    return this.sendObject(response, bucket, objectPath, 'private, max-age=60');
  }

  private async sendObject(
    response: FileResponseLike,
    bucket: StorageBucket,
    objectPath: string,
    cacheControl: string,
  ): Promise<void> {
    if (!this.storage.servesFilesLocally || !isSafeStoragePath(objectPath)) {
      throw AppException.notFound('File not found');
    }
    const body = await this.storage.readObject(bucket, objectPath);
    if (body === null) {
      throw AppException.notFound('File not found');
    }
    response.setHeader('Content-Type', contentTypeForStoragePath(objectPath));
    response.setHeader('Cache-Control', cacheControl);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.status(200).send(body);
  }
}
