import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contentTypeForStoragePath, isSafeStoragePath } from './storage.constants';
import { LocalStorageDriver } from './local-storage.driver';

describe('LocalStorageDriver', () => {
  let root: string;
  let driver: LocalStorageDriver;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rentok-storage-'));
    driver = new LocalStorageDriver({
      rootDir: root,
      publicBaseUrl: 'http://localhost:3000/api/v1/files/public/',
      signingSecret: 'unit-test-signing-secret-123456',
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('stores, reads and deletes objects by bucket/path', async () => {
    const body = Buffer.from('hello-webp');
    await driver.putObject({
      bucket: 'listing-photos',
      path: 'listing-1/photo-1.webp',
      body,
      contentType: 'image/webp',
    });
    await expect(driver.readObject('listing-photos', 'listing-1/photo-1.webp')).resolves.toEqual(body);
    await driver.deleteObject('listing-photos', 'listing-1/photo-1.webp');
    await expect(driver.readObject('listing-photos', 'listing-1/photo-1.webp')).resolves.toBeNull();
    await expect(driver.deleteObject('listing-photos', 'listing-1/photo-1.webp')).resolves.toBeUndefined();
  });

  it('builds public URLs and verifies HMAC-signed URLs', async () => {
    await driver.putObject({
      bucket: 'verification-documents',
      path: 'user-1/doc.pdf',
      body: Buffer.from('%PDF-1.4'),
      contentType: 'application/pdf',
    });
    expect(driver.publicUrl('listing-photos', 'l/p.webp')).toBe(
      'http://localhost:3000/api/v1/files/public/listing-photos/l/p.webp',
    );

    const url = driver.signedUrl('verification-documents', 'user-1/doc.pdf', 300);
    expect(url).toMatch(
      /^http:\/\/localhost:3000\/api\/v1\/files\/signed\/verification-documents\/user-1\/doc\.pdf\?expires=\d+&signature=[A-Za-z0-9_-]+$/,
    );
    const parsed = new URL(url);
    const expires = Number(parsed.searchParams.get('expires'));
    const signature = parsed.searchParams.get('signature') ?? '';
    expect(driver.verifySignedRequest('verification-documents', 'user-1/doc.pdf', expires, signature)).toBe(true);

    // Tampering with the path, expiry or signature invalidates the link.
    expect(driver.verifySignedRequest('verification-documents', 'user-1/other.pdf', expires, signature)).toBe(false);
    expect(driver.verifySignedRequest('verification-documents', 'user-1/doc.pdf', expires + 1, signature)).toBe(false);
    expect(driver.verifySignedRequest('verification-documents', 'user-1/doc.pdf', expires, `${signature}x`)).toBe(false);
    expect(driver.verifySignedRequest('verification-documents', 'user-1/doc.pdf', 1, signature)).toBe(false);
  });

  it('rejects traversal and unsafe object paths', async () => {
    expect(isSafeStoragePath('listing-1/photo.webp')).toBe(true);
    expect(isSafeStoragePath('')).toBe(false);
    expect(isSafeStoragePath('../secret.webp')).toBe(false);
    expect(isSafeStoragePath('listing-1/../../secret.webp')).toBe(false);
    expect(isSafeStoragePath('listing-1/photo with spaces.webp')).toBe(false);
    await expect(driver.readObject('listing-photos', '../../etc/passwd')).resolves.toBeNull();
    await expect(
      driver.putObject({
        bucket: 'listing-photos',
        path: '../escape.webp',
        body: Buffer.from('x'),
        contentType: 'image/webp',
      }),
    ).rejects.toThrow(/Unsafe storage object path/);
  });

  it('derives content types from extensions', () => {
    expect(contentTypeForStoragePath('a/b.webp')).toBe('image/webp');
    expect(contentTypeForStoragePath('a/b.PNG')).toBe('image/png');
    expect(contentTypeForStoragePath('a/b.pdf')).toBe('application/pdf');
    expect(contentTypeForStoragePath('a/b.bin')).toBe('application/octet-stream');
    expect(contentTypeForStoragePath('a/b')).toBe('application/octet-stream');
  });
});
