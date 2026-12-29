import { normalizeOptionalBio, publicRoleLabel } from './profile-mappers';

describe('profile mappers', () => {
  it('maps stored roles to public labels without exposing admins', () => {
    expect(publicRoleLabel('landlord')).toBe('landlord');
    expect(publicRoleLabel('both')).toBe('landlord');
    expect(publicRoleLabel('tenant')).toBe('tenant');
    expect(publicRoleLabel('admin')).toBe('');
  });

  it('normalizes optional bios (null and blank become null)', () => {
    expect(normalizeOptionalBio(null)).toBeNull();
    expect(normalizeOptionalBio('   ')).toBeNull();
    expect(normalizeOptionalBio('  Looking for a 2BHK  ')).toBe('Looking for a 2BHK');
  });
});
