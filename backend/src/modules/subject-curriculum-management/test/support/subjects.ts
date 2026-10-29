import Id from '@/modules/@shared/domain/value-object/id.value-object';
import Subject from '../../domain/entity/subject.entity';
import MemorySubjectRepository from '../../infrastructure/repositories/memory-repository/subject.repository';

export const activeSubjects = (organization: string, ids: string[]) =>
  new MemorySubjectRepository([
    {
      masterId: organization,
      records: [...new Set(ids)].map(
        id => new Subject({ id: new Id(id), name: 'Fixture reference', description: '' })
      ),
    },
  ]);
