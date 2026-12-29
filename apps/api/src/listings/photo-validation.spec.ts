import {
  detectImageType,
  listingPhotoPaths,
  variantPath,
} from './photo-validation';

describe('photo validation helpers', () => {
  it('sniffs JPEG, PNG and WebP by magic bytes only', () => {
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBe('jpeg');

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(detectImageType(png)).toBe('png');

    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)]);
    expect(detectImageType(webp)).toBe('webp');
  });

  it('rejects GIF, SVG, text and truncated buffers', () => {
    expect(detectImageType(Buffer.from('GIF89a'))).toBeNull();
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectImageType(Buffer.from('RIFFxxxxWAVE'))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
    expect(detectImageType(Buffer.from([0xff, 0xd8]))).toBeNull();
  });

  it('derives variant paths from the stored full-size key', () => {
    expect(variantPath('listing-a/photo-b.webp', 'full')).toBe('listing-a/photo-b.webp');
    expect(variantPath('listing-a/photo-b.webp', 'medium')).toBe('listing-a/photo-b_medium.webp');
    expect(variantPath('listing-a/photo-b.webp', 'thumb')).toBe('listing-a/photo-b_thumb.webp');
    expect(variantPath('listing-a/photo-b', 'thumb')).toBe('listing-a/photo-b_thumb');
  });

  it('builds the three deterministic storage paths for a new photo', () => {
    expect(listingPhotoPaths('l1', 'p1')).toEqual({
      full: 'l1/p1.webp',
      medium: 'l1/p1_medium.webp',
      thumb: 'l1/p1_thumb.webp',
    });
  });
});
