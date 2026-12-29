import { agreementDocumentPath, isPdf } from './agreement-validation';

describe('agreement document validation', () => {
  it('detects PDF magic bytes regardless of client MIME type', () => {
    expect(isPdf(Buffer.from('%PDF-1.7\n...'))).toBe(true);
    expect(isPdf(Buffer.from('%PDF-'))).toBe(true);
    expect(isPdf(Buffer.from('%PD'))).toBe(false);
    expect(isPdf(Buffer.from('not a pdf'))).toBe(false);
    expect(isPdf(Buffer.from([0xff, 0xd8, 0xff]))).toBe(false);
    expect(isPdf(Buffer.alloc(0))).toBe(false);
  });

  it('builds safe tenancy-scoped object paths', () => {
    expect(agreementDocumentPath('tenancy-id', 'doc-id')).toBe('tenancy-id/doc-id.pdf');
  });
});
