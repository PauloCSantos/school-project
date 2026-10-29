import { AcademicHistory } from '../gateway/academic-history.gateway';
import { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import SubjectGateway from '../gateway/subject.gateway';
import CreateCurriculum from '../usecases/curriculum/create.usecase';
import DeleteCurriculum from '../usecases/curriculum/delete.usecase';
import FindAllCurriculum from '../usecases/curriculum/find-all.usecase';
import FindCurriculum from '../usecases/curriculum/find.usecase';
import RemoveSubjects from '../usecases/curriculum/remove-subjects.usecase';
import UpdateCurriculum from '../usecases/curriculum/update.usecase';
import CurriculumFacade from '../facade/facade/curriculum.facade';
import AddSubjects from '../usecases/curriculum/add-subjects.usecase';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import CurriculumGateway from '../gateway/curriculum.gateway';

export default class CurriculumFacadeFactory {
  static create(
    repository: CurriculumGateway,
    policiesService: PoliciesServiceInterface,
    subjects: SubjectGateway,
    history: AcademicHistory,
    version: (organization: string, id: string) => number,
    unitOfWork: UnitOfWork
  ): CurriculumFacade {
    const createCurriculum = new CreateCurriculum(repository, policiesService, subjects);
    const deleteCurriculum = new DeleteCurriculum(repository, policiesService);
    const findAllCurriculum = new FindAllCurriculum(repository, policiesService);
    const findCurriculum = new FindCurriculum(repository, policiesService);
    const updateCurriculum = new UpdateCurriculum(repository, policiesService);
    const addSubjects = new AddSubjects(repository, policiesService, subjects);
    const removeSubjects = new RemoveSubjects(
      repository,
      policiesService,
      subjects,
      history,
      version
    );
    const facade = new CurriculumFacade({
      unitOfWork,
      createCurriculum,
      deleteCurriculum,
      findAllCurriculum,
      findCurriculum,
      updateCurriculum,
      addSubjects,
      removeSubjects,
    });

    return facade;
  }
}
