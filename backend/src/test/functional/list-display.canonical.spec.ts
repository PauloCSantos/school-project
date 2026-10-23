import { randomUUID } from 'crypto';
import { DisplayReferenceService } from '@/modules/@shared/application/services/display-reference.service';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

/** Complementary resolver cases: HTTP policy is covered by people-lifecycle. */
describe('FR-015 shared display resolver', () => {
  it('AC-FR-015-04/05: resolves profile IDs through the resource tenant and preserves order/duplicates/missing references', () => {
    const database = new MemoryDatabase();
    const display = new DisplayReferenceService(database);
    const personA = randomUUID(),
      personB = randomUUID(),
      profile = randomUUID();
    const missing = randomUUID();
    const longName = 'Ána ' + 'Maria '.repeat(40) + '<Escola> & Martins';
    database
      .collection('people', () => new Map())
      .set(personA, { name: { fullName: longName } });
    database
      .collection('people', () => new Map())
      .set(personB, { name: { fullName: 'Outra Pessoa' } });
    database
      .collection('teacherProfiles', () => new Map())
      .set(
        'A',
        new Map([
          [profile, { userId: personA }],
          [missing, { userId: randomUUID() }],
        ])
      );
    database
      .collection('teacherProfiles', () => new Map())
      .set('B', new Map([[profile, { userId: personB }]]));
    expect(
      display.profiles('A', RoleUsersEnum.TEACHER, [profile, missing, profile])
    ).toEqual([
      { id: profile, displayName: longName },
      { id: missing, displayName: null },
      { id: profile, displayName: longName },
    ]);
    expect(display.profiles('B', RoleUsersEnum.TEACHER, [profile])).toEqual([
      { id: profile, displayName: 'Outra Pessoa' },
    ]);
    expect(display.profiles('C', RoleUsersEnum.TEACHER, [profile])).toEqual([
      { id: profile, displayName: null },
    ]);
    expect(display.profiles('A', RoleUsersEnum.STUDENT, [profile])).toEqual([
      { id: profile, displayName: null },
    ]);
  });

  it('AC-FR-015-04: absent/empty names preserve IDs and infrastructure failures are not converted to null', () => {
    const database = new MemoryDatabase();
    const display = new DisplayReferenceService(database);
    database
      .collection('people', () => new Map())
      .set('blank', { name: { fullName: '  ' } });
    expect(display.people(['missing', 'blank'])).toEqual([
      { id: 'missing', displayName: null },
      { id: 'blank', displayName: null },
    ]);
    jest.spyOn(database, 'collection').mockImplementation(() => {
      throw new Error('read failed');
    });
    expect(() => display.person('missing')).toThrow('read failed');
  });
});
