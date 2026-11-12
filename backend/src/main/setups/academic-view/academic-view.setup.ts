import { AcademicViewRoute } from '@/modules/academic-view/interface/academic-view.route';
import { AcademicViewService } from '@/modules/academic-view/application/academic-view.service';
import type { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import type TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';

export default function initializeAcademicView(
  server: HttpServer,
  token: TokenService,
  ...dependencies: ConstructorParameters<typeof AcademicViewService>
): void {
  new AcademicViewRoute(
    server,
    token,
    new AcademicViewService(...dependencies),
    dependencies[0]
  ).routes();
}
