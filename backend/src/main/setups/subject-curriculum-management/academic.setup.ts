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
  curricula: MemoryCurriculumRepository
): AcademicStructureFacade {
  const facade = new AcademicService(
    new MemoryUnitOfWork(database),
    subjects,
    curricula,
    policies,
    new MemoryAcademicReplays(database),
    new MemoryAcademicHistory(database)
  );
  new AcademicRoute(server, token, facade).routes();
  return facade;
}
