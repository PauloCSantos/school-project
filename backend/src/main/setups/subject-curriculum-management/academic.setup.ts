import type { AdvanceAcademicFulfillment } from '@/modules/subject-curriculum-management/application/public';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  AcademicPolicyFacade,
  AcademicRoutineFacade,
} from '@/modules/evaluation-note-attendance-management/application/public';
import type { OfferingLessonFacade } from '@/modules/schedule-lesson-management/application/public';
import type { AcademicStateGateway } from '@/modules/subject-curriculum-management/application/gateway/academic-state.gateway';
import { AcademicStructureOperations } from '@/modules/subject-curriculum-management/application/services/academic-structure-operations';
import { AcademicCurriculumService } from '@/modules/subject-curriculum-management/application/services/academic-curriculum.service';
import { AcademicShiftsService } from '@/modules/subject-curriculum-management/application/services/academic-shifts.service';
import {
  AcademicOfferingsService,
  type StudentOfferingAttempts,
} from '@/modules/subject-curriculum-management/application/services/academic-offerings.service';
import { AcademicOfferingsRoute } from '@/modules/subject-curriculum-management/interface/route/academic-offerings.route';
import { CurriculumActivationCoordinator } from '@/application/coordination/curriculum-activation.coordinator';
import { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { MemoryAcademicHistory } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-history.repository';
import { AcademicStructureFacade } from '@/modules/subject-curriculum-management/application/public';
import { MemoryAcademicReplays } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-replays.repository';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { AcademicService } from '@/modules/subject-curriculum-management/application/services/academic.service';
import { AcademicRoute } from '@/modules/subject-curriculum-management/interface/route/academic.route';
import MemorySubjectRepository from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/subject.repository';
import MemoryCurriculumRepository from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/curriculum.repository';

export default function initializeAcademic(
  server: HttpServer,
  token: TokenService,
  policies: PoliciesService,
  database: MemoryDatabase,
  subjects: MemorySubjectRepository,
  curricula: MemoryCurriculumRepository,
  state?: AcademicStateGateway,
  operations?: AcademicStructureOperations
): AcademicStructureFacade {
  const facade = new AcademicService(
    new MemoryUnitOfWork(database),
    subjects,
    curricula,
    policies,
    new MemoryAcademicReplays(database),
    new MemoryAcademicHistory(database),
    state,
    operations
  );
  new AcademicRoute(server, token, facade).routes();
  return facade;
}

export function initializeR12Academic(
  server: HttpServer,
  token: TokenService,
  database: MemoryDatabase,
  repositories: {
    subjects: MemorySubjectRepository;
    curricula: MemoryCurriculumRepository;
    state: AcademicStateGateway;
  },
  dependencies: {
    operations: AcademicStructureOperations;
    policies: AcademicPolicyFacade;
    lessons: OfferingLessonFacade;
    routine: AcademicRoutineFacade;
    studentOfferingAttempts: StudentOfferingAttempts;
    advanceFulfillment?: AdvanceAcademicFulfillment;
    validateSchedule: (context: TokenData, lessonId: string) => Promise<void>;
  }
) {
  const { subjects, curricula, state } = repositories;
  const unitOfWork = new MemoryUnitOfWork(database);
  const { operations } = dependencies;
  const curriculumStructure = new AcademicCurriculumService(
    unitOfWork,
    curricula,
    subjects,
    state,
    operations
  );
  const shifts = new AcademicShiftsService(unitOfWork, state, operations);
  const activation = new CurriculumActivationCoordinator(
    unitOfWork,
    curriculumStructure,
    dependencies.policies
  );
  const offerings = new AcademicOfferingsService(
    unitOfWork,
    state,
    operations,
    (context, curriculumId, ordinal) =>
      activation.prepareOffering(context, curriculumId, ordinal),
    dependencies.lessons,
    dependencies.routine,
    dependencies.validateSchedule,
    dependencies.studentOfferingAttempts,
    dependencies.advanceFulfillment
  );
  const routes = new AcademicOfferingsRoute(
    server,
    token,
    shifts,
    curriculumStructure,
    (context, id, body, match, key) =>
      activation.configure(context, id, body, match, key),
    offerings
  );
  routes.routes();
  return { curriculumStructure, offerings, routes };
}
