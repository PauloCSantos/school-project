import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import { AcademicService } from '@/modules/subject-curriculum-management/application/services/academic.service';
import type { AcademicStructureFacade } from '@/modules/subject-curriculum-management/application/public';
import { MemoryAcademicReplays } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-replays.repository';
import { MemoryAcademicHistory } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-history.repository';
import MemorySubjectRepository from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/subject.repository';
import MemoryCurriculumRepository from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/curriculum.repository';

const actor = {
  email: 'manager@example.test',
  masterId: new Id().value,
  role: RoleUsersEnum.MASTER,
};
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
};

function fixture() {
  const database = new MemoryDatabase();
  const unitOfWork = new MemoryUnitOfWork(database);
  const subjects = new MemorySubjectRepository(undefined, database);
  const curricula = new MemoryCurriculumRepository(undefined, database);
  const replays = new MemoryAcademicReplays(database);
  const facade: AcademicStructureFacade = new AcademicService(
    unitOfWork,
    subjects,
    curricula,
    new PoliciesService(),
    replays,
    new MemoryAcademicHistory(database)
  );
  return { database, unitOfWork, subjects, curricula, replays, facade };
}

describe('Academic structure facade in the shared unit of work', () => {
  it('PRD ADR-0020: independent facade list pins entities and versions to the same published snapshot', async () => {
    const { facade, subjects } = fixture();
    const created = await facade.create(
      actor,
      'subjects',
      { name: 'Original', description: '' },
      new Id().value
    );
    const staged = deferred();
    const release = deferred();
    const findAll = subjects.findAll.bind(subjects);
    const storage = jest
      .spyOn(subjects, 'findAll')
      .mockImplementationOnce(async (...args) => {
        const result = await findAll(...args);
        staged.resolve();
        await release.promise;
        return result;
      });
    const listing = facade.list(actor, 'subjects', {});
    await staged.promise;
    try {
      await facade.patch(
        actor,
        'subjects',
        created.data.id,
        { name: 'New publication' },
        '"1"'
      );
    } finally {
      release.resolve();
    }
    expect((await listing).data).toEqual([created.data]);
    expect((await facade.get(actor, 'subjects', created.data.id)).data).toMatchObject({
      name: 'New publication',
      version: 2,
    });
    storage.mockRestore();
  });

  it('PRD ADR-0020: nested facade writes participate in the owner transaction and discard roots, replay and history on failure', async () => {
    const { facade, database, unitOfWork } = fixture();
    const key = new Id().value;
    const subject = await facade.create(
      actor,
      'subjects',
      { name: 'Existing', description: '' },
      new Id().value
    );
    const curriculum = await facade.create(
      actor,
      'curricula',
      { name: 'Existing course', yearsToComplete: 1, subjectIds: [subject.data.id] },
      new Id().value
    );
    await expect(
      unitOfWork.write(async () => {
        await facade.associate(actor, curriculum.data.id, subject.data.id, '"1"', true);
        await facade.create(
          actor,
          'subjects',
          { name: 'Candidate', description: '' },
          key
        );
        throw new Error('owner transaction failed');
      })
    ).rejects.toThrow('owner transaction failed');
    expect(await facade.get(actor, 'curricula', curriculum.data.id)).toEqual(curriculum);
    expect((await facade.list(actor, 'subjects', {})).data).toEqual([subject.data]);
    expect(database.collection('academic.curriculum.removals', () => [])).toEqual([]);
    const retry = await facade.create(
      actor,
      'subjects',
      { name: 'Candidate', description: '' },
      key
    );
    expect(retry.data.version).toBe(1);
    expect((await facade.list(actor, 'subjects', {})).data).toHaveLength(2);
  });
  it('REGRESSION: public facade rejects malformed lifecycle filter values without coercion', async () => {
    const { facade } = fixture();
    for (const kind of ['subjects', 'curricula'] as const) {
      for (const state of [['active'], { toString: () => 'active' }]) {
        await expect(facade.list(actor, kind, { state })).rejects.toMatchObject({
          code: 'BAD_REQUEST',
        });
      }
    }
  });
});
