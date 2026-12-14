import type { EventsService } from '../services/events.service';

/** Calendar application surface used by the HTTP adapters. */
export type EventFacade = Pick<
  EventsService,
  'list' | 'get' | 'create' | 'replayCreation' | 'patch' | 'remove'
>;
export type { EventEnvelope, EventView } from '../gateway/calendar-event.gateway';
