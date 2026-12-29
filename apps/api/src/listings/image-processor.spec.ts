import sharp from 'sharp';
import { processListingPhoto } from './image-processor';

async function makeImage(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 120, g: 160, b: 200 } } })
    .jpeg()
    .toBuffer();
}

describe('processListingPhoto', () => {
  it('renders full, medium and thumb WebP variants capped at their max widths', async () => {
    const processed = await processListingPhoto(await makeImage(2400, 1200));

    const full = await sharp(processed.full).metadata();
    const medium = await sharp(processed.medium).metadata();
    const thumb = await sharp(processed.thumb).metadata();

    expect(full.format).toBe('webp');
    expect(full.width).toBe(1600);
    expect(full.height).toBe(800);
    expect(medium.width).toBe(800);
    expect(thumb.width).toBe(400);
  });

  it('never upscales small images', async () => {
    const processed = await processListingPhoto(await makeImage(300, 200));
    const full = await sharp(processed.full).metadata();
    expect(full.width).toBe(300);
    expect(full.height).toBe(200);
  });

  it('rejects corrupt image bytes', async () => {
    const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
    await expect(processListingPhoto(fakeJpeg)).rejects.toThrow();
  });
});
