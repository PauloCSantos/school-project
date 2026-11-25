import type { AcademicStateGateway } from '@/modules/subject-curriculum-management/application/gateway/academic-state.gateway';
import MemorySubjectRepository from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/subject.repository';
import { MemoryAcademicHistory } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-history.repository';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import AuthUserMiddleware from '@/modules/@shared/interface/middleware/authUser.middleware';
import MemoryCurriculumRepository from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/curriculum.repository';
import CreateCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/create.usecase';
import FindCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/find.usecase';
import FindAllCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/find-all.usecase';
import UpdateCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/update.usecase';
import DeleteCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/delete.usecase';
import AddSubjects from '@/modules/subject-curriculum-management/application/usecases/curriculum/add-subjects.usecase';
import RemoveSubjects from '@/modules/subject-curriculum-management/application/usecases/curriculum/remove-subjects.usecase';
import { CurriculumController } from '@/modules/subject-curriculum-management/interface/controller/curriculum.controller';
import { CurriculumRoute } from '@/modules/subject-curriculum-management/interface/route/curriculum.route';
import { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

export default function initializeCurriculum(
  express: HttpServer,
  tokenService: TokenService,
  policiesService: PoliciesService,
  _isProd: boolean,
  database?: MemoryDatabase,
  structure?: AcademicStateGateway
): MemoryCurriculumRepository {
  const sharedDatabase = database ?? new MemoryDatabase();
  const curriculumRepository = new MemoryCurriculumRepository(undefined, sharedDatabase);
  policiesService.registerResource('curriculum', curriculumRepository);
  const subjects = new MemorySubjectRepository(undefined, sharedDatabase);

  const createCurriculumUsecase = new CreateCurriculum(
    curriculumRepository,
    policiesService,
    subjects
  );
  const findCurriculumUsecase = new FindCurriculum(curriculumRepository, policiesService);
  const findAllCurriculumUsecase = new FindAllCurriculum(
    curriculumRepository,
    policiesService
  );
  const updateCurriculumUsecase = new UpdateCurriculum(
    curriculumRepository,
    policiesService,
    subjects,
    undefined,
    undefined,
    structure
  );
  const deleteCurriculumUsecase = new DeleteCurriculum(
    curriculumRepository,
    policiesService,
    subjects,
    undefined,
    undefined,
    structure
  );
  const addSubjects = new AddSubjects(
    curriculumRepository,
    policiesService,
    subjects,
    undefined,
    undefined,
    structure
  );
  const removeSubjects = new RemoveSubjects(
    curriculumRepository,
    policiesService,
    subjects,
    new MemoryAcademicHistory(sharedDatabase),
    (organization, id) => curriculumRepository.version(organization, id),
    structure
  );

  const curriculumController = new CurriculumController(
    createCurriculumUsecase,
    findCurriculumUsecase,
    findAllCurriculumUsecase,
    updateCurriculumUsecase,
    deleteCurriculumUsecase,
    addSubjects,
    removeSubjects
  );

  const allowedRoles: RoleUsers[] = [
    RoleUsersEnum.MASTER,
    RoleUsersEnum.ADMINISTRATOR,
    RoleUsersEnum.TEACHER,
    RoleUsersEnum.STUDENT,
  ];
  const authUserMiddleware = new AuthUserMiddleware(tokenService, allowedRoles);
  const curriculumRoute = new CurriculumRoute(
    curriculumController,
    express,
    authUserMiddleware
  );
  curriculumRoute.routes();
  return curriculumRepository;
}
