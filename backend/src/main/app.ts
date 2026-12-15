import { academicConflict } from '@/modules/subject-curriculum-management/application/public';
import { AcademicOfferingClosureCoordinator } from '@/application/coordination/academic-offering-closure.coordinator';
import { ConcludedRecordCorrectionCoordinator } from '@/application/coordination/concluded-record-correction.coordinator';
import { AcademicPendingService } from '@/modules/evaluation-note-attendance-management/application/services/academic-pending.service';
import { ConcludedCorrectionsService } from '@/modules/evaluation-note-attendance-management/application/services/concluded-corrections.service';
import { ConcludedCorrectionsRoute } from '@/modules/evaluation-note-attendance-management/interface/route/concluded-corrections.route';
import { MemoryClosedOfferingResultsRepository } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/closed-offering-results.repository';
import { MemoryConcludedCorrectionsRepository } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/concluded-corrections.repository';
import { AcademicConclusionCoordinator, createFulfillmentVersionAdvancer } from '@/application/coordination/academic-conclusion.coordinator';
import { AcademicFulfillmentService } from '@/modules/academic-view/application/academic-fulfillment.service';
import { AcademicFulfillmentRoute } from '@/modules/academic-view/interface/route/academic-fulfillment.route';
import { MemoryAcademicConclusionsRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-conclusions.repository';
import { AcademicEntryScoreService } from '@/modules/evaluation-note-attendance-management/application/services/academic-entry-score.service';
import { AcademicRecognitionService } from '@/modules/evaluation-note-attendance-management/application/services/academic-recognition.service';
import { AcademicRecognitionRoute } from '@/modules/evaluation-note-attendance-management/interface/route/academic-recognition.route';
import { MemoryAcademicRecognitionRepository } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/academic-recognition.repository';
import { AcademicDistributionCoordinator } from '@/application/coordination/academic-distribution.coordinator';
import { AcademicEvaluationCoordinator } from '@/application/coordination/academic-evaluation.coordinator';
import { AcademicGradeCoordinator } from '@/application/coordination/academic-grade.coordinator';
import { AcademicRecoveryService } from '@/modules/evaluation-note-attendance-management/application/services/academic-recovery.service';
import { AcademicRecoveryRoute } from '@/modules/evaluation-note-attendance-management/interface/route/academic-recovery.route';
import { MemoryAcademicRecoveryRepository } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/academic-recovery.repository';
import { AcademicResultsQueryService } from '@/modules/academic-view/application/academic-results-query.service';
import { AcademicGradeBatchService } from '@/modules/evaluation-note-attendance-management/application/services/academic-grade-batch.service';
import { AcademicResultsRoute } from '@/modules/evaluation-note-attendance-management/interface/route/academic-results.route';
import { MemoryAcademicResults } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/academic-results.repository';
import { academicInvalid } from '@/modules/subject-curriculum-management/application/public';
import { AcademicOfferingScheduleFacade } from '@/modules/subject-curriculum-management/application/public';
import { AcademicScheduleCoordinator } from '@/application/coordination/academic-schedule.coordinator';
import { AcademicScheduleRoute } from '@/modules/schedule-lesson-management/interface/route/academic-schedule.route';
import { AcademicCatalogService, legacyGradeStudents } from '@/modules/academic-view/application/academic-catalog.service';
import {
  academicInterval,
  academicIntervalsOverlap,
} from '@/modules/schedule-lesson-management/domain/value-object/academic-interval.value-object';
import type { OfferingLessonReference } from '@/modules/schedule-lesson-management/application/public';
import { StructureLessonEnrollment } from '@/modules/schedule-lesson-management/application/usecases/schedule/lesson-enrollment';
import { MemoryAcademicJourneyRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-journey.repository';
import { AcademicJourneyService } from '@/modules/subject-curriculum-management/application/services/academic-journey.service';
import { AcademicJourneyRoute } from '@/modules/subject-curriculum-management/interface/route/academic-journey.route';
import { AcademicStructureOperations } from '@/modules/subject-curriculum-management/application/services/academic-structure-operations';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { LegacyIndividualRecordsRoute } from '@/modules/evaluation-note-attendance-management/interface/route/legacy-individual-records.route';
import initializeEvaluation from './setups/evaluation-note-attendance-management/evaluation.setup';
import { LegacyEvaluationCommands } from '@/modules/evaluation-note-attendance-management/application/services/legacy-evaluation.commands';
import { AcademicGradingQueryService, AcademicRoutineService } from '@/modules/evaluation-note-attendance-management/application/services/academic-routine.facade';
import { MemoryRecordsState } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/records-state.repository';
import { authenticatePeople, PeopleCredentialCoordinator } from '@/application/coordination/people-credential.coordinator';
import { IdentityCredentials } from '@/modules/authentication-authorization-management/application/services/identity-credentials.facade';
import { MemoryPeopleStore } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-store.repository';
import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import {
  CryptoSessionSecrets,
  JwtSessionTokens,
  RepositorySessionCredentials,
  SystemSessionClock,
} from '@/modules/authentication-authorization-management/infrastructure/services/session-crypto.service';
import { MemorySessionRepository } from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/session.repository';
import { ExistingPeopleIdentityFacade } from '@/modules/user-management/application/public';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { AcademicOperationReceipts } from '@/modules/@shared/application/operation-receipts';
import { AcademicOperationReceiptsRoute } from '@/modules/@shared/infraestructure/http/operation-receipts.route';
import { MemoryAcademicReceiptRepository } from '@/modules/@shared/infraestructure/memory/operation-receipts.repository';
import { allowedSessionOrigins } from './config/http';
import initializeAcademicView from './setups/academic-view/academic-view.setup';
import MemoryNoteRepository from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/note.repository';
import MemoryAttendanceRepository from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/attendance.repository';
import { AcademicPolicyService } from '@/modules/evaluation-note-attendance-management/application/services/academic-policy.service';
import { AcademicPolicyRoute } from '@/modules/evaluation-note-attendance-management/interface/route/academic-policy.route';
import { MemoryAcademicPolicyRepository } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/academic-policy.repository';
import { AcademicRecordsService } from '@/modules/evaluation-note-attendance-management/application/services/academic-records.service';
import { AcademicOccurrencesService } from '@/modules/evaluation-note-attendance-management/application/services/academic-occurrences.service';
import { AcademicOccurrencesRoute } from '@/modules/evaluation-note-attendance-management/interface/route/academic-occurrences.route';
import { MemoryAcademicOccurrenceRepository } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/academic-occurrence.repository';
import { AcademicRecordsRoute } from '@/modules/evaluation-note-attendance-management/interface/route/academic-records.route';
import MemoryLessonRepository from '@/modules/schedule-lesson-management/infrastructure/repositories/memory-repository/lesson.repository';
import MemoryEvaluationRepository from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/evaluation.repository';
import { TeacherTransferCoordinator } from '@/application/coordination/teacher-transfer.coordinator';
import { LessonStructureFacade } from '@/modules/schedule-lesson-management/application/usecases/lesson/structure.facade';
import { CanonicalLessonService } from '@/modules/schedule-lesson-management/application/usecases/lesson/canonical.service';
import UpdateLesson from '@/modules/schedule-lesson-management/application/usecases/lesson/update.usecase';
import { EvaluationTransferFacade } from '@/modules/evaluation-note-attendance-management/application/services/evaluation-transfer.facade';
import initializeAcademic, {
  initializeR12Academic,
} from './setups/subject-curriculum-management/academic.setup';
import { MemoryAcademicStateRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-state.repository';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { PeopleService } from '@/modules/user-management/application/services/people.service';
import { PeopleRoute } from '@/modules/user-management/interface/route/people.route';
import { AssistedFirstAccessCoordinator } from '@/application/coordination/assisted-first-access.coordinator';
import { AssistedFirstAccessRoute } from '@/modules/authentication-authorization-management/interface/route/assisted-first-access.route';
import { AssistedRegistrationRoute } from '@/modules/user-management/interface/route/assisted-registration.route';
import { AssistedRegistrationService } from '@/modules/user-management/application/services/assisted-registration.service';
import { MemoryAssistedRegistrationStore } from '@/modules/user-management/infrastructure/repositories/memory-repository/assisted-registration-store.repository';
import { ContextualAuthorizationService } from '@/modules/@shared/application/services/contextual-authorization.service';
import { config, isProd } from '@/main/config/env';
import { ExpressAdapter } from '@/modules/@shared/infraestructure/http/express.adapter';
import initializeUserMaster from './setups/user-management/user-master.setup';
import initializeUserAdministrator from './setups/user-management/user-administrator.setup';
import initializeUserStudent from './setups/user-management/user-student.setup';
import initializeUserTeacher from './setups/user-management/user-teacher.setup';
import initializeUserWorker from './setups/user-management/user-worker.setup';
import initializeSubject from './setups/subject-curriculum-management/subject.setup';
import initializeCurriculum from './setups/subject-curriculum-management/curriculum.setup';
import initializeSchedule from './setups/schedule-lesson-management/schedule.setup';
import initializeLesson from './setups/schedule-lesson-management/lesson.setup';
import initializeEvent from './setups/event-calendar-management/event.setup';
import initializeAuthUser from './setups/authentication-authorization-management/auth-user.setup';
import tokenInstance from './config/token-service.instance';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import MemoryUserRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/user.repository';
import { UserService } from '@/modules/user-management/application/services/user.service';
import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import { EmailAuthValidatorService } from '@/modules/user-management/application/services/email-auth-validator.service';
import MemoryUserAdministratorRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/administrator.repository';
import MemoryUserMasterRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/master.repository';
import MemoryUserStudentRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/student.repository';
import MemoryUserTeacherRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/teacher.repository';
import MemoryUserWorkerRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/worker.repository';
import MasterFacadeFactory from '@/modules/user-management/application/factory/master-facade.factory';
import AdministratorFacadeFactory from '@/modules/user-management/application/factory/administrator-facade.factory';
import TeacherFacadeFactory from '@/modules/user-management/application/factory/teacher-facade.factory';
import StudentFacadeFactory from '@/modules/user-management/application/factory/student-facade.factory';
import WorkerFacadeFactory from '@/modules/user-management/application/factory/worker-facade.factory';
import { TenantService } from '@/modules/user-management/application/services/tenant.service';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';

export function createApplication(options: { clock?: () => Date } = {}) {
  const appCfg = config;
  const database = new MemoryDatabase();
  const unitOfWork = new MemoryUnitOfWork(database);
  const expressHttp = new ExpressAdapter(unitOfWork, {
    allowedOrigins: allowedSessionOrigins(),
    // Complete onboarding preflight precedes publication; unexpected failure has no rollback guarantee.
    publicRegistration: work => database.publishInOrder(work),
  });
  const tokenService = tokenInstance(appCfg.jwt.secret);

  const authUserService = new AuthUserService();
  const policiesService = new PoliciesService();
  const userRepository = new MemoryUserRepository(undefined, database);

  const userService = new UserService(userRepository);
  const authUserRepository = new MemoryAuthUserRepository(
    authUserService,
    undefined,
    database
  );
  const peopleStore = new MemoryPeopleStore(database);
  const identityCredentials = new IdentityCredentials(
    authUserRepository,
    authUserService
  );
  const emailValidatorService = new EmailAuthValidatorService({
    verify: async email => Boolean(peopleStore.identity(email.trim().toLowerCase())),
  });

  const userMasterRepository = new MemoryUserMasterRepository(undefined, database);
  const userAdministratorRepository = new MemoryUserAdministratorRepository(
    undefined,
    database
  );
  const userTeacherRepository = new MemoryUserTeacherRepository(undefined, database);
  const userStudentRepository = new MemoryUserStudentRepository(undefined, database);
  const userWorkerRepository = new MemoryUserWorkerRepository(undefined, database);

  const tenantRepository = new MemoryTenantRepository([], database);
  const peopleReferences = new PeopleReferencesService(
    new MemoryPeopleReferencesRepository(database),
    unitOfWork
  );
  const activePersonId = (context: TokenData) => peopleReferences.activePersonId(context);
  const academicOperationReceipts = new AcademicOperationReceipts(
    new MemoryAcademicReceiptRepository(database),
    unitOfWork,
    activePersonId,
    options.clock
  );
  new AcademicOperationReceiptsRoute(expressHttp, academicOperationReceipts, bearer =>
    tokenService.validateToken(bearer)
  ).routes();
  const academicPolicyRepository = new MemoryAcademicPolicyRepository(database);
  const resourceAuthorization = new ContextualAuthorizationService(peopleReferences);
  policiesService.configureResources(resourceAuthorization);
  for (const [module, gateway] of Object.entries({
    student: userStudentRepository,
    teacher: userTeacherRepository,
    worker: userWorkerRepository,
    administrator: userAdministratorRepository,
    master: userMasterRepository,
  })) {
    policiesService.registerResource(module, gateway);
  }
  const tenantService = new TenantService(tenantRepository);

  const masterFacade = MasterFacadeFactory.create(
    userMasterRepository,
    emailValidatorService,
    policiesService,
    userService,
    tenantService
  );
  const administratorFacade = AdministratorFacadeFactory.create(
    userAdministratorRepository,
    emailValidatorService,
    policiesService,
    userService
  );
  const teacherFacade = TeacherFacadeFactory.create(
    userTeacherRepository,
    emailValidatorService,
    policiesService,
    userService
  );
  const studentFacade = StudentFacadeFactory.create(
    userStudentRepository,
    emailValidatorService,
    policiesService,
    userService
  );
  const workerFacade = WorkerFacadeFactory.create(
    userWorkerRepository,
    emailValidatorService,
    policiesService,
    userService
  );

  const peopleData = new PeopleService(peopleStore, tenantRepository, unitOfWork);
  const assistedRegistration = new AssistedRegistrationService(
    new MemoryAssistedRegistrationStore(database),
    unitOfWork,
    access => authenticatePeople(access, peopleData, tokenService),
    activePersonId,
    peopleData,
    options.clock
  );
  const people = new PeopleCredentialCoordinator(
    peopleData,
    identityCredentials,
    tokenService,
    unitOfWork,
    assistedRegistration
  );
  new AssistedRegistrationRoute(expressHttp, assistedRegistration).routes();
  new AssistedFirstAccessRoute(
    expressHttp,
    new AssistedFirstAccessCoordinator(
      assistedRegistration,
      identityCredentials,
      people,
      unitOfWork,
      options.clock
    )
  ).routes();
  new PeopleRoute(expressHttp, people).routes();
  initializeUserMaster(
    expressHttp,
    tokenService,
    userMasterRepository,
    emailValidatorService,
    policiesService,
    userService,
    tenantService,
    isProd
  );
  initializeUserAdministrator(
    expressHttp,
    tokenService,
    userAdministratorRepository,
    emailValidatorService,
    policiesService,
    userService,
    isProd
  );
  initializeUserStudent(
    expressHttp,
    tokenService,
    userStudentRepository,
    emailValidatorService,
    policiesService,
    userService,
    isProd
  );
  initializeUserTeacher(
    expressHttp,
    tokenService,
    userTeacherRepository,
    emailValidatorService,
    policiesService,
    userService,
    isProd
  );
  initializeUserWorker(
    expressHttp,
    tokenService,
    userWorkerRepository,
    emailValidatorService,
    policiesService,
    userService,
    isProd
  );
  const subjects = initializeSubject(
    expressHttp,
    tokenService,
    policiesService,
    isProd,
    database
  );
  const academicState = new MemoryAcademicStateRepository(database);
  const curricula = initializeCurriculum(
    expressHttp,
    tokenService,
    policiesService,
    isProd,
    database,
    academicState
  );
  const operations = new AcademicStructureOperations(
    academicOperationReceipts,
    activePersonId
  );
  const academicStructure = initializeAcademic(
    expressHttp,
    tokenService,
    policiesService,
    database,
    subjects,
    curricula,
    academicState,
    operations
  );
  const lessonRepository = new MemoryLessonRepository(undefined, database);
  const evaluationRepository = new MemoryEvaluationRepository(undefined, database);
  const requireOpenLesson = (context: TokenData, lessonId: string) => {
    const school = context.masterId;
    if (academicState.offerIds(school, lessonId).some(id =>
      academicState.findOffering(school, id)?.state === 'concluded'
    )) academicConflict('OFFERING_CONCLUDED', 'A realização concluída permanece preservada.');
  };
  const lessonService = new CanonicalLessonService(
    unitOfWork,
    lessonRepository,
    policiesService,
    lessonRepository,
    peopleReferences,
    requireOpenLesson
  );
  const lessonStructure = new LessonStructureFacade(
    lessonService,
    new UpdateLesson(lessonRepository, policiesService),
    unitOfWork
  );
  const academicPolicies = new AcademicPolicyService(
    unitOfWork,
    academicPolicyRepository,
    academicOperationReceipts,
    activePersonId,
    options.clock,
    async (context, policyId) => {
      const school = context.masterId;
      const lessons = await lessonStructure.listOfferingLessons(context);
      return lessons.some(lesson =>
        academicState.offerIds(school, lesson.id).some(offeringId =>
          academicState.findOffering(school, offeringId)?.policyId === policyId
        )
      );
    }
  );
  new AcademicPolicyRoute(expressHttp, academicPolicies, bearer =>
    tokenService.validateToken(bearer)
  ).routes();
  const evaluationTransfer = new EvaluationTransferFacade(
    evaluationRepository,
    lessonStructure,
    unitOfWork,
    policiesService
  );
  const teacherTransfer = new TeacherTransferCoordinator(
    lessonStructure,
    evaluationTransfer,
    unitOfWork
  );
  const scheduleRepository = initializeSchedule(
    expressHttp,
    tokenService,
    policiesService,
    isProd,
    database,
    lessonRepository,
    academicStructure,
    peopleReferences,
    options.clock,
    (context, lessonId) => academicState.offerIds(context.masterId, lessonId).length > 0
  );
  const journeyRepository = new MemoryAcademicJourneyRepository(database);
  const conclusionHistory = new MemoryAcademicConclusionsRepository(database);
  const advanceFulfillment = createFulfillmentVersionAdvancer(conclusionHistory, {
    getAttempt: (schoolId, id) => journeyRepository.getAttempt(schoolId, id),
    listAttempts: schoolId => journeyRepository.listAttempts(schoolId),
  });
  const enrollment = new StructureLessonEnrollment(lessonRepository, unitOfWork);
  const legacyGradeOccupancy = async (school: string) => {
    const grades = await scheduleRepository.findAll(school, Number.MAX_SAFE_INTEGER, 0);
    return { grades, studentsByLesson: legacyGradeStudents(grades) };
  };
  const academicOfferings = new AcademicOfferingScheduleFacade(academicState);
  const academicSchedule = new AcademicScheduleCoordinator({
    unitOfWork,
    lessons: lessonService,
    transfers: teacherTransfer,
    enrollment,
    structure: academicOfferings,
    listAttempts: school => journeyRepository.listAttempts(school),
    legacyGradeOccupancy,
    people: peopleReferences,
    queries: operations,
    receipts: academicOperationReceipts,
  });
  initializeLesson(
    expressHttp,
    tokenService,
    policiesService,
    isProd,
    database,
    lessonRepository,
    lessonService,
    teacherTransfer,
    academicSchedule
  );
  new AcademicScheduleRoute(expressHttp, tokenService, academicSchedule).routes();
  const eventRepository = initializeEvent(
    expressHttp,
    tokenService,
    policiesService,
    isProd,
    database,
    people,
    options.clock
  );
  policiesService.registerResource('evaluation', evaluationRepository);
  const noteRepository = new MemoryNoteRepository(undefined, database);
  const attendanceRepository = new MemoryAttendanceRepository(undefined, database);
  policiesService.registerResource('note', noteRepository);
  policiesService.registerResource('attendance', attendanceRepository);
  const recordsState = new MemoryRecordsState(database);
  const records = new AcademicRecordsService(
    unitOfWork,
    evaluationRepository,
    noteRepository,
    attendanceRepository,
    lessonStructure,
    policiesService,
    peopleReferences,
    recordsState,
    (context, lessonId) => academicOfferings.offeringIds(context, lessonId).length > 0,
    advanceFulfillment,
    requireOpenLesson
  );
  initializeEvaluation(
    expressHttp,
    tokenService,
    policiesService,
    isProd,
    database,
    evaluationRepository,
    new LegacyEvaluationCommands(records, evaluationRepository, unitOfWork)
  );
  const closedResults = new MemoryClosedOfferingResultsRepository(database);
  const academicRoutine = new AcademicRoutineService(records, evaluationTransfer, closedResults);
  const { curriculumStructure, offerings, routes: offeringRoutes } = initializeR12Academic(
    expressHttp,
    tokenService,
    database,
    { subjects, curricula, state: academicState },
    {
      operations,
      policies: academicPolicies,
      lessons: lessonStructure,
      routine: academicRoutine,
      studentOfferingAttempts: context =>
        academicJourneys.studentOfferingAttempts(context),
      advanceFulfillment,
      validateSchedule: (context, lessonId) =>
        academicSchedule.verifyAssociation(context, lessonId),
    }
  );
  const lessonIntervals = (lesson: OfferingLessonReference) =>
    lesson.meetings.map(meeting =>
      academicInterval(meeting.weekday, meeting.startTime, lesson.durationMinutes)
    );
  const catalog = new AcademicCatalogService(
    (first, firstDates, second, secondDates) =>
      lessonIntervals(first).some(
        interval =>
          interval &&
          lessonIntervals(second).some(
            peer =>
              peer && academicIntervalsOverlap(interval, firstDates, peer, secondDates)
          )
      ),
    (lesson, shift) =>
      lessonIntervals(lesson).every(
        interval =>
          interval &&
          interval.startMinute >= shift.startMinute &&
          interval.endMinute <= shift.endMinute
      )
  );
  const academicJourneys = new AcademicJourneyService({
    unitOfWork,
    journeys: journeyRepository,
    state: academicState,
    curricula,
    subjects,
    curriculumStructure,
    operations,
    receipts: academicOperationReceipts,
    people: peopleReferences,
    lessons: enrollment,
    listLegacyGradeStudents: async school => (await legacyGradeOccupancy(school)).studentsByLesson,
    routine: academicRoutine,
    catalog,
    advanceFulfillment,
    clock: options.clock,
  });
  new AcademicJourneyRoute(expressHttp, tokenService, academicJourneys).routes();
  const boundPolicy = async (context: TokenData, policyId: string) =>
    academicPolicyRepository.find(context.masterId, policyId) ??
      academicInvalid('POLICY_MISSING', 'A realização precisa de uma política acadêmica.');
  const academicGrades = new AcademicGradeCoordinator(
    unitOfWork,
    academicJourneys,
    academicOfferings,
    records,
    academicOperationReceipts,
    async (context, gradeId) => (await records.get('note', context, gradeId)).data,
    {
      grades: new AcademicGradeBatchService(unitOfWork, records),
      lessons: lessonStructure,
      evaluation: async (context, id) => (await records.get('evaluation', context, id)).data,
      advanceEvaluation: (context, id) => records.advanceEvaluation(context, id),
    }
  );
  const distributions = new AcademicDistributionCoordinator(
    unitOfWork,
    lessonStructure,
    academicStructure,
    academicOfferings,
    boundPolicy,
    async (context, id) => lessonRepository.advanceVersion(context.masterId, id),
    records,
    academicOperationReceipts,
    (context, lessonId) => academicJourneys.visibleGradingOfferings(context, lessonId)
  );
  const academicOccurrences = new AcademicOccurrencesService({
    unitOfWork,
    advanceFulfillment,
    occurrences: new MemoryAcademicOccurrenceRepository(database),
    lessons: lessonStructure,
    offerings: academicOfferings,
    attempts: (context, lessonId) => academicJourneys.gradingCoverageForLesson(context, lessonId).attempts,
    student: async context => (await peopleReferences.ownParticipant(context)).profileId,
    page: operations.page.bind(operations),
    receipts: academicOperationReceipts,
    journal: recordsState,
    records,
  });
  new AcademicOccurrencesRoute(expressHttp, tokenService, academicOccurrences, database).routes();
  const recognitionHistory = new MemoryAcademicRecognitionRepository(database);
  const academicRecognition = new AcademicRecognitionService({
    unitOfWork,
    advanceFulfillment,
    structure: academicJourneys,
    history: recognitionHistory,
    compareFulfillment: (context, id) => conclusions.compareForRevision(context, id),
    receipts: academicOperationReceipts,
    operations,
    clock: options.clock,
  });
  const academicEntryScore = new AcademicEntryScoreService({
    unitOfWork,
    advanceFulfillment,
    structure: academicJourneys,
    offerings: academicOfferings,
    facts: records,
    history: recognitionHistory,
    receipts: academicOperationReceipts,
    operations,
    clock: options.clock,
  });
  new AcademicRecognitionRoute(
    expressHttp, tokenService, academicRecognition, academicEntryScore, database
  ).routes();
  const gradingQuery = new AcademicGradingQueryService(
    records, new MemoryAcademicResults(database), recognitionHistory
  );
  const academicRecovery = new AcademicRecoveryService({
    unitOfWork,
    advanceFulfillment,
    structure: academicJourneys,
    offerings: academicOfferings,
    grading: gradingQuery,
    policy: boundPolicy,
    history: new MemoryAcademicRecoveryRepository(database),
    receipts: academicOperationReceipts,
    operations,
    clock: options.clock,
  });
  new AcademicRecoveryRoute(expressHttp, tokenService, academicRecovery, database).routes();
  const academicResults = new AcademicResultsQueryService(
    unitOfWork,
    academicJourneys,
    gradingQuery,
    academicOccurrences,
    academicOfferings,
    boundPolicy,
    operations.page.bind(operations),
    academicRecovery,
    academicRecognition,
    academicRoutine
  );
  const conclusions: AcademicConclusionCoordinator = new AcademicConclusionCoordinator({
    unitOfWork,
    fulfillment: new AcademicFulfillmentService(academicJourneys, academicResults, academicRecognition),
    history: conclusionHistory,
    operations,
    receipts: academicOperationReceipts,
    authorizeJourney: (context, id) => academicJourneys.getJourney(context, id),
    clock: options.clock,
  });
  const pending = new AcademicPendingService({
    records,
    grading: gradingQuery,
    policy: (context, id) => academicPolicyRepository.find(context.masterId, id),
    attempts: (context, lesson, id) => academicJourneys.offeringAttemptsForLesson(context, lesson, id),
    attendance: (context, attempt) => academicOccurrences.attendanceCompleteness(context, attempt),
    result: (context, attempt) => academicResults.calculateAttemptResult(context, attempt.journeyId, attempt),
  });
  offeringRoutes.closureRoutes(
    new AcademicOfferingClosureCoordinator(unitOfWork, operations, offerings, pending, academicRoutine, options.clock)
  );
  const corrections = new ConcludedRecordCorrectionCoordinator({
    unitOfWork,
    operations,
    receipts: academicOperationReceipts,
    offerings,
    versions: academicOfferings,
    corrections: new ConcludedCorrectionsService(
      records,
      closedResults,
      new MemoryConcludedCorrectionsRepository(database),
      (context, id) => academicJourneys.getGradingAttempt(context, id)
    ),
    snapshots: academicRoutine,
    recalculate: academicResults.recalculateFrozenResult.bind(academicResults),
    compareFulfillment: (context, id) => conclusions.compareForRevision(context, id),
    advanceFulfillment,
    clock: options.clock,
  });
  new ConcludedCorrectionsRoute(expressHttp, tokenService, corrections, database).routes();
  new AcademicFulfillmentRoute(expressHttp, tokenService, conclusions, database).routes();
  new AcademicResultsRoute(
    expressHttp, tokenService, distributions, academicGrades, academicResults
  ).routes();
  const academicEvaluations = new AcademicEvaluationCoordinator(
    records,
    academicOperationReceipts,
    lessonStructure,
    academicOfferings,
    (context, lessonId) => academicJourneys.gradingCoverageForLesson(context, lessonId),
    options.clock
  );
  new AcademicRecordsRoute(
    expressHttp, tokenService, records, database, academicGrades, academicEvaluations, academicOccurrences
  ).routes();
  new LegacyIndividualRecordsRoute(
    expressHttp,
    tokenService,
    records,
    unitOfWork,
    academicOccurrences
  ).routes();
  initializeAcademicView(
    expressHttp,
    tokenService,
    unitOfWork,
    lessonStructure,
    academicRoutine,
    peopleReferences
  );
  const sessionClock = new SystemSessionClock();
  const sessionSecrets = new CryptoSessionSecrets();
  initializeAuthUser(
    expressHttp,
    tokenService,
    tenantRepository,
    tenantService,
    authUserService,
    policiesService,
    authUserRepository,
    masterFacade,
    administratorFacade,
    teacherFacade,
    studentFacade,
    workerFacade,
    isProd,
    peopleReferences,
    {
      clock: sessionClock,
      secrets: sessionSecrets,
      credentials: new RepositorySessionCredentials(authUserRepository, sessionSecrets),
      tokens: new JwtSessionTokens(appCfg.jwt.secret, sessionClock),
      repository: new MemorySessionRepository(),
    },
    allowedSessionOrigins()
  );

  return {
    http: expressHttp,
    unitOfWork,
    peopleFacade: new ExistingPeopleIdentityFacade(people),
    database,
    authUserRepository,
    tenantRepository,
    lessonRepository,
    scheduleRepository,
    eventRepository,
    evaluationRepository,
    academicRoutine,
    academicOperationReceipts,
  };
}

async function startServer() {
  createApplication().http.listen(config.port);
}

if (require.main === module)
  startServer().catch(err => {
    console.error('Fatal error: ', err);
    process.exit(1);
  });
