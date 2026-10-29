import { Session } from '../../domain/entity/session.entity';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

describe('Session absolute lifecycle', () => {
  it('retains context, checks exact credential/membership snapshots and absolute expiration', () => {
    const session = new Session(
      'id',
      'holder@example.test',
      'organization',
      RoleUsersEnum.STUDENT,
      'credential',
      'membership',
      1000
    );
    expect(session.isValid(999)).toBe(true);
    expect(session.isValid(1000)).toBe(false);
    expect(session.matches('credential', 'membership')).toBe(true);
    expect(session.matches('changed', 'membership')).toBe(false);
    expect(session.matches('credential', 'changed')).toBe(false);
    expect(session.organizationId).toBe('organization');
    expect(session.role).toBe('student');
  });
  it('revocation cannot be undone even while the absolute lifetime remains', () => {
    const session = new Session(
      'id',
      'holder@example.test',
      'organization',
      RoleUsersEnum.MASTER,
      'credential',
      'membership',
      1000
    );
    session.revoke();
    session.revoke();
    expect(session.isValid(1)).toBe(false);
  });
});
