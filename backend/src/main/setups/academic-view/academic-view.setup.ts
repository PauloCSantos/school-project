import { AcademicViewRoute } from '@/modules/academic-view/interface/academic-view.route';
import { AcademicViewService } from '@/modules/academic-view/application/academic-view.service';
import { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';

export default function initializeAcademicView(
  server: HttpServer,
  token: TokenService,
  database: MemoryDatabase,
  ...gateways: ConstructorParameters<typeof AcademicViewService> extends [
    MemoryDatabase,
    ...infer G,
  ]
    ? G
    : never
): void {
  new AcademicViewRoute(
    server,
    token,
    new AcademicViewService(database, ...gateways),
    database
  ).routes();
}
