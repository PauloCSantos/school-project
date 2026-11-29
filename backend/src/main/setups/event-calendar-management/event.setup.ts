import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import type { PeopleIdentityFacade } from '@/modules/user-management/application/public';
import { EventsService } from '@/modules/event-calendar-management/application/services/events.service';
import { CanonicalEventsRoute } from '@/modules/event-calendar-management/interface/route/canonical-events.route';
import MemoryEventRepository from '@/modules/event-calendar-management/infrastructure/repositories/memory-repository/event.repository';
import { MemoryCalendarEventRepository } from '@/modules/event-calendar-management/infrastructure/repositories/memory-repository/calendar-event.repository';

/** Both contracted HTTP shapes share one application implementation and one database. */
export default function initializeEvent(
  server: HttpServer,
  _tokenService: TokenService,
  policies: PoliciesService,
  _isProd: boolean,
  database: MemoryDatabase,
  people: PeopleIdentityFacade,
  clock?: () => Date
): MemoryEventRepository {
  // Stateless adapters participate in the same database's snapshot and publication queue.
  const unitOfWork = new MemoryUnitOfWork(database);
  const references = new PeopleReferencesService(
    new MemoryPeopleReferencesRepository(database),
    unitOfWork
  );
  const records = new MemoryEventRepository(undefined, database);
  const repository = new MemoryCalendarEventRepository(records, database);
  const events = new EventsService(
    unitOfWork,
    repository,
    people,
    policies,
    clock,
    references
  );
  new CanonicalEventsRoute(server, events).routes();
  return records;
}
