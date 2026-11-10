import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { EventError } from '../errors/event.error';

export type EventDetails = {
  name: string;
  occurredOn: string;
  weekday: string;
  startTime: string;
  type: string;
  place: string;
};
export type EventSnapshot = EventDetails & {
  id: string;
  creatorId: string;
  state: string;
  version: number;
};
const days = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

/** Calendar root. All changes preserve identity and authorship and advance one version. */
export class CalendarEvent {
  private constructor(private value: EventSnapshot) {}

  static restore(snapshot: EventSnapshot): CalendarEvent {
    return new CalendarEvent({ ...snapshot });
  }

  static create(id: string, creatorId: string, details: EventDetails, today: string) {
    CalendarEvent.temporal(details, today);
    return new CalendarEvent({ ...details, id, creatorId, state: 'active', version: 1 });
  }

  get snapshot(): EventSnapshot {
    return { ...this.value };
  }

  update(patch: Partial<EventDetails>, today: string): void {
    const next = { ...this.value };
    for (const key of [
      'name',
      'occurredOn',
      'weekday',
      'startTime',
      'type',
      'place',
    ] as const) {
      if (key in patch) next[key] = patch[key]!;
    }
    CalendarEvent.temporal(next, today, this.value);
    this.value = { ...next, version: this.value.version + 1 };
  }

  deactivate(): void {
    this.value = { ...this.value, state: 'inactive', version: this.value.version + 1 };
  }

  private static temporal(next: EventDetails, today: string, current?: EventDetails) {
    const changed = (['occurredOn', 'weekday', 'startTime'] as const).some(
      key => current?.[key] !== next[key]
    );
    if (current && current.occurredOn < today && changed)
      throw new EventError(
        ErrorKindEnum.VALIDATION,
        'PAST_EVENT_LOCKED',
        'Dados temporais do evento passado estão bloqueados.'
      );
    if ((!current || current.occurredOn >= today) && next.occurredOn < today)
      throw new EventError(
        ErrorKindEnum.VALIDATION,
        'EVENT_DATE_PAST',
        'A data deve ser hoje ou futura.'
      );
    if (days[new Date(next.occurredOn + 'T00:00:00Z').getUTCDay()] !== next.weekday)
      throw new EventError(
        ErrorKindEnum.VALIDATION,
        'WEEKDAY_MISMATCH',
        'Dia incompatível com a data.'
      );
  }
}
