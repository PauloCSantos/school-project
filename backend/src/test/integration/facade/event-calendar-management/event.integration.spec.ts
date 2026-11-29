import { randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import type {
  CalendarEventGateway,
  EventReplay,
} from '@/modules/event-calendar-management/application/gateway/calendar-event.gateway';
import { CalendarEvent } from '@/modules/event-calendar-management/domain/entity/calendar-event';
import { MemoryCalendarEventRepository } from '@/modules/event-calendar-management/infrastructure/repositories/memory-repository/calendar-event.repository';
import MemoryEventRepository from '@/modules/event-calendar-management/infrastructure/repositories/memory-repository/event.repository';

const today = '2026-11-10';
const makeEvent = () =>
  CalendarEvent.create(
    randomUUID(),
    randomUUID(),
    {
      name: 'Feira institucional',
      occurredOn: today,
      weekday: 'tuesday',
      startTime: '09:00',
      type: 'Cultural',
      place: 'Escola',
    },
    today
  );
const replayFor = (event: CalendarEvent): EventReplay => ({
  digest: 'payload-confirmado',
  expires: 86400000,
  result: {
    data: {
      ...event.snapshot,
      creator: { id: event.snapshot.creatorId, displayName: 'Ana Martins' },
    },
    meta: { version: event.snapshot.version },
  },
});

/** Integration of the Calendar port with the shared memory publication boundary. */
describe('Calendar persistence and replay integration', () => {
  const organizationId = randomUUID();
  let unitOfWork: MemoryUnitOfWork;
  let gateway: CalendarEventGateway;

  beforeEach(() => {
    const database = new MemoryDatabase();
    unitOfWork = new MemoryUnitOfWork(database);
    gateway = new MemoryCalendarEventRepository(
      new MemoryEventRepository(undefined, database),
      database
    );
  });

  it('PRD roots and replay DTOs are detached from persisted state until explicitly saved', async () => {
    const event = makeEvent();
    const original = event.snapshot;
    const replay = replayFor(event);
    const expectedReplay = structuredClone(replay);
    await unitOfWork.write(async () => {
      await gateway.save(organizationId, event);
      await gateway.saveReplay('confirmed', replay);
    });

    event.update({ name: 'Unsaved original' }, today);
    replay.result.data.creator.displayName = 'Unsaved caller mutation';
    await unitOfWork.read(async () => {
      const found = await gateway.get(organizationId, original.id);
      const listed = await gateway.list(organizationId);
      expect(found?.snapshot).toEqual(original);
      expect(listed.map(row => row.snapshot)).toEqual([original]);
      found!.update({ name: 'Unsaved detail' }, today);
      listed[0].deactivate();
      const returnedReplay = await gateway.replay('confirmed');
      expect(returnedReplay).toEqual(expectedReplay);
      returnedReplay!.result.data.creator.displayName = 'Unsaved reader mutation';
    });

    await unitOfWork.read(async () => {
      expect((await gateway.get(organizationId, original.id))?.snapshot).toEqual(
        original
      );
      expect((await gateway.list(organizationId)).map(row => row.snapshot)).toEqual([
        original,
      ]);
      expect(await gateway.replay('confirmed')).toEqual(expectedReplay);
    });
  });

  it('EDGE CASES failed publication discards event, version and replay changes together', async () => {
    const event = makeEvent();
    const original = event.snapshot;
    const originalReplay = replayFor(event);
    await unitOfWork.write(async () => {
      await gateway.save(organizationId, event);
      await gateway.saveReplay('confirmed', originalReplay);
    });

    await expect(
      unitOfWork.write(async () => {
        const candidate = (await gateway.get(organizationId, original.id))!;
        candidate.update({ place: 'Alteração não publicada' }, today);
        await gateway.save(organizationId, candidate);
        await gateway.saveReplay('confirmed', replayFor(candidate));
        await gateway.saveReplay('unconfirmed', replayFor(candidate));
        expect((await gateway.get(organizationId, original.id))?.snapshot).toEqual(
          candidate.snapshot
        );
        expect((await gateway.replay('confirmed'))?.result.meta.version).toBe(2);
        throw new Error('Controlled failure before publication');
      })
    ).rejects.toThrow('Controlled failure before publication');

    await unitOfWork.read(async () => {
      expect((await gateway.get(organizationId, original.id))?.snapshot).toEqual(
        original
      );
      expect(await gateway.replay('confirmed')).toEqual(originalReplay);
      expect(await gateway.replay('unconfirmed')).toBeUndefined();
    });
  });
});
