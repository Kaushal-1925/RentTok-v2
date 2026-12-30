import { detectPdfJpgPng, MAX_DOCUMENT_BYTES } from './document-validation';

describe('document upload validation', () => {
  it('caps private documents at 15 MB', () => {
    expect(MAX_DOCUMENT_BYTES).toBe(15 * 1024 * 1024);
  });

  it('sniffs PDF, PNG and JPEG from magic bytes', () => {
    expect(detectPdfJpgPng(Buffer.from('%PDF-1.7\n'))).toEqual({
      extension: 'pdf',
      contentType: 'application/pdf',
    });
    expect(detectPdfJpgPng(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toEqual({
      extension: 'png',
      contentType: 'image/png',
    });
    expect(detectPdfJpgPng(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toEqual({
      extension: 'jpg',
      contentType: 'image/jpeg',
    });
  });

  it('rejects unsupported, truncated and empty buffers', () => {
    expect(detectPdfJpgPng(Buffer.alloc(0))).toBeNull();
    expect(detectPdfJpgPng(Buffer.from('%PD'))).toBeNull();
    expect(detectPdfJpgPng(Buffer.from('\x89PNG\r\n\x1a'))).toBeNull();
    expect(detectPdfJpgPng(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(detectPdfJpgPng(Buffer.from('GIF89a'))).toBeNull();
    expect(detectPdfJpgPng(Buffer.from('not a document'))).toBeNull();
  });
});
