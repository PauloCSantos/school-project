import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import {
  CalendarEventGateway,
  EventReplay,
} from '../../../application/gateway/calendar-event.gateway';
import { CalendarEvent } from '../../../domain/entity/calendar-event';
import { EventMapperProps } from '../../mapper/event.mapper';
import MemoryEventRepository from './event.repository';

/** Maps the existing tenant bucket to the Calendar root; owns storage and replay details. */
export class MemoryCalendarEventRepository implements CalendarEventGateway {
  constructor(
    private readonly records: MemoryEventRepository,
    private readonly database: MemoryDatabase
  ) {
    this.replays();
  }

  private restore(organizationId: string, record: EventMapperProps) {
    return CalendarEvent.restore({
      id: record.id,
      creatorId: record.creator,
      name: record.name,
      occurredOn: record.date.toISOString().slice(0, 10),
      weekday: record.day,
      startTime: record.hour,
      type: record.type,
      place: record.place,
      state: record.state ?? 'active',
      version: this.records.version(organizationId, record.id),
    });
  }
  async get(organizationId: string, id: string) {
    const record = this.records.records(organizationId).find(record => record.id === id);
    return record ? this.restore(organizationId, record) : null;
  }
  async list(organizationId: string) {
    return this.records
      .records(organizationId)
      .map(record => this.restore(organizationId, record));
  }
  async save(organizationId: string, event: CalendarEvent) {
    const value = event.snapshot;
    this.records.saveRecord(organizationId, {
      id: value.id,
      creator: value.creatorId,
      name: value.name,
      date: new Date(value.occurredOn + 'T00:00:00Z'),
      day: value.weekday,
      hour: value.startTime,
      type: value.type,
      place: value.place,
      state: value.state,
    });
  }
  private replays() {
    return this.database.collection('eventReplays', () => new Map<string, EventReplay>());
  }
  async replay(key: string) {
    const value = this.replays().get(key);
    return value ? structuredClone(value) : undefined;
  }
  async saveReplay(key: string, replay: EventReplay) {
    this.replays().set(key, structuredClone(replay));
  }
}
