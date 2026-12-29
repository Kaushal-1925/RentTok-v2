import sharp from 'sharp';
import { PHOTO_VARIANTS } from './photo-validation';

export interface ProcessedListingPhoto {
  full: Buffer;
  medium: Buffer;
  thumb: Buffer;
}

const MAX_INPUT_PIXELS = 60_000_000;

async function renderVariant(input: Buffer, maxWidth: number, quality: number): Promise<Buffer> {
  return sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width: maxWidth, withoutEnlargement: true, fit: 'inside' })
    .webp({ quality })
    .toBuffer();
}

/**
 * Re-encodes an uploaded listing photo into normalised WebP variants (EXIF orientation applied,
 * metadata stripped). Processing happens synchronously in the upload request; moving it to a
 * BullMQ worker is deferred.
 */
export async function processListingPhoto(input: Buffer): Promise<ProcessedListingPhoto> {
  const [full, medium, thumb] = await Promise.all([
    renderVariant(input, PHOTO_VARIANTS.full.maxWidth, PHOTO_VARIANTS.full.quality),
    renderVariant(input, PHOTO_VARIANTS.medium.maxWidth, PHOTO_VARIANTS.medium.quality),
    renderVariant(input, PHOTO_VARIANTS.thumb.maxWidth, PHOTO_VARIANTS.thumb.quality),
  ]);
  return { full, medium, thumb };
}
