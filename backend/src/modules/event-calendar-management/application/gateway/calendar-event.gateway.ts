import { CalendarEvent } from '../../domain/entity/calendar-event';
import { DisplayReference } from '@/modules/user-management/application/public';
import { EventSnapshot } from '../../domain/entity/calendar-event';

export type EventView = EventSnapshot & { creator: DisplayReference };
export type EventEnvelope = { data: EventView; meta: { version: number } };
export type EventReplay = { digest: string; result: EventEnvelope; expires: number };

/** Calendar persistence and idempotency participate in the caller's UnitOfWork. */
export interface CalendarEventGateway {
  get(organizationId: string, id: string): Promise<CalendarEvent | null>;
  list(organizationId: string): Promise<CalendarEvent[]>;
  save(organizationId: string, event: CalendarEvent): Promise<void>;
  replay(key: string): Promise<EventReplay | undefined>;
  saveReplay(key: string, replay: EventReplay): Promise<void>;
}
