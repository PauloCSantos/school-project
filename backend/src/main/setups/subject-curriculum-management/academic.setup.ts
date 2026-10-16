import { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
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
): void {
  new AcademicRoute(
    server,
    token,
    new AcademicService(database, subjects, curricula, policies)
  ).routes();
}
