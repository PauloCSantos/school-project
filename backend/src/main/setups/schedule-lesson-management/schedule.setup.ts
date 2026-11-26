import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { CanonicalScheduleService } from '@/modules/schedule-lesson-management/application/usecases/schedule/canonical.service';
import MemoryLessonRepository from '@/modules/schedule-lesson-management/infrastructure/repositories/memory-repository/lesson.repository';
import type { AcademicStructureFacade } from '@/modules/subject-curriculum-management/application/public';
import type { PeopleReferencesFacade } from '@/modules/user-management/application/public';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { StructureLessonEnrollment } from '@/modules/schedule-lesson-management/application/usecases/schedule/lesson-enrollment';
import AuthUserMiddleware from '@/modules/@shared/interface/middleware/authUser.middleware';
import MemoryScheduleRepository from '@/modules/schedule-lesson-management/infrastructure/repositories/memory-repository/schedule.repository';
import CreateSchedule from '@/modules/schedule-lesson-management/application/usecases/schedule/create.usecase';
import FindSchedule from '@/modules/schedule-lesson-management/application/usecases/schedule/find.usecase';
import FindAllSchedule from '@/modules/schedule-lesson-management/application/usecases/schedule/find-all.usecase';
import UpdateSchedule from '@/modules/schedule-lesson-management/application/usecases/schedule/update.usecase';
import DeleteSchedule from '@/modules/schedule-lesson-management/application/usecases/schedule/delete.usecase';
import AddLessons from '@/modules/schedule-lesson-management/application/usecases/schedule/add-lessons.usecase';
import RemoveLessons from '@/modules/schedule-lesson-management/application/usecases/schedule/remove-lessons.usecase';
import { ScheduleController } from '@/modules/schedule-lesson-management/interface/controller/schedule.controller';
import ScheduleRoute from '@/modules/schedule-lesson-management/interface/route/schedule.route';
import { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

export default function initializeSchedule(
  express: HttpServer,
  tokenService: TokenService,
  policiesService: PoliciesService,
  _isProd: boolean,
  database = new MemoryDatabase(),
  lessons?: MemoryLessonRepository,
  structure?: AcademicStructureFacade,
  people?: PeopleReferencesFacade,
  clock: () => Date = () => new Date(),
  isAcademic?: (context: TokenData, lessonId: string) => boolean
): MemoryScheduleRepository {
  const scheduleRepository = new MemoryScheduleRepository(undefined, database);
  policiesService.registerResource('schedule', scheduleRepository);

  const unitOfWork = new MemoryUnitOfWork(database);
  const canonical =
    lessons && structure && people
      ? new CanonicalScheduleService(
          unitOfWork,
          scheduleRepository,
          lessons,
          structure,
          policiesService,
          scheduleRepository,
          new StructureLessonEnrollment(lessons, unitOfWork),
          people,
          clock,
          isAcademic
        )
      : undefined;
  const createScheduleUsecase = new CreateSchedule(
    scheduleRepository,
    policiesService,
    canonical?.commands
  );
  const findScheduleUsecase = new FindSchedule(scheduleRepository, policiesService);
  const findAllScheduleUsecase = new FindAllSchedule(scheduleRepository, policiesService);
  const updateScheduleUsecase = new UpdateSchedule(
    scheduleRepository,
    policiesService,
    canonical?.commands
  );
  const deleteScheduleUsecase = new DeleteSchedule(
    scheduleRepository,
    policiesService,
    canonical?.commands
  );
  const addLessons = new AddLessons(
    scheduleRepository,
    policiesService,
    canonical?.commands
  );
  const removeLessons = new RemoveLessons(
    scheduleRepository,
    policiesService,
    canonical?.commands
  );

  const scheduleController = new ScheduleController(
    createScheduleUsecase,
    findScheduleUsecase,
    findAllScheduleUsecase,
    updateScheduleUsecase,
    deleteScheduleUsecase,
    addLessons,
    removeLessons
  );

  const allowedRoles: RoleUsers[] = [
    RoleUsersEnum.MASTER,
    RoleUsersEnum.ADMINISTRATOR,
    RoleUsersEnum.TEACHER,
    RoleUsersEnum.STUDENT,
  ];
  const authUserMiddleware = new AuthUserMiddleware(tokenService, allowedRoles);
  const scheduleRoute = new ScheduleRoute(
    scheduleController,
    express,
    authUserMiddleware,
    tokenService,
    canonical
  );
  scheduleRoute.routes();
  return scheduleRepository;
}
