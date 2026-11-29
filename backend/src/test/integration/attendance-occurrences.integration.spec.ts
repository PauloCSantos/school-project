import { randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import Attendance from '@/modules/evaluation-note-attendance-management/domain/entity/attendance.entity';
import MemoryAttendanceRepository from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/attendance.repository';
import { MemoryRecordsState } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/records-state.repository';
import { declareAcademicOccurrence } from '@/modules/evaluation-note-attendance-management/domain/entity/realized-academic-occurrence.entity';
import { MemoryAcademicOccurrenceRepository } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/academic-occurrence.repository';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

describe('Individual attendance persistence boundary', () => {
  const tenant = randomUUID();
  const props = () => ({
    lesson: randomUUID(),
    student: randomUUID(),
    present: false,
    date: new Date('2026-10-19'),
    hour: '08:00' as Hour,
    day: 'mon' as DayOfWeek,
  });
  it('PRD: uniqueness includes the immutable owner and equivalent replay preserves the original id/version', async () => {
    const database = new MemoryDatabase();
    const unit = new MemoryUnitOfWork(database);
    const repo = new MemoryAttendanceRepository(undefined, database);
    const input = props();
    const original = new Attendance(input);
    await unit.write(() => repo.create(tenant, original));
    expect(await unit.write(() => repo.create(tenant, new Attendance(input)))).toBe(
      original.id.value
    );
    await expect(
      unit.write(() => repo.create(tenant, new Attendance({ ...input, present: true })))
    ).rejects.toThrow('Ocorrência já existente');
    const colleague = new Attendance({ ...input, student: randomUUID(), present: true });
    await unit.write(() => repo.create(tenant, colleague));
    expect(await repo.findAll(tenant)).toHaveLength(2);
    expect(repo.version(tenant, original.id.value)).toBe(1);
    expect(repo.version(tenant, colleague.id.value)).toBe(1);
    expect((await repo.find(tenant, original.id.value))?.present).toBe(false);
  });
  it('REGRESSION: failed publication rolls back individual state, version and journal together; history is returned by value', async () => {
    const database = new MemoryDatabase();
    const unit = new MemoryUnitOfWork(database);
    const repo = new MemoryAttendanceRepository(undefined, database);
    const journal = new MemoryRecordsState(database);
    const record = new Attendance(props());
    await unit.write(() => repo.create(tenant, record));
    const write = async () => {
      const current = (await repo.find(tenant, record.id.value))!;
      current.present = true;
      await repo.update(tenant, current);
      journal.appendAudit({
        kind: 'attendance',
        id: current.id.value,
        actor: {
          masterId: tenant,
          email: 'teacher@example.test',
          role: RoleUsersEnum.TEACHER,
        },
        previousVersion: 1,
        version: 2,
        before: { present: false },
        after: { present: true },
      });
    };
    await expect(
      unit.write(async () => {
        await write();
        throw new Error('failed publication');
      })
    ).rejects.toThrow('failed publication');
    expect((await repo.find(tenant, record.id.value))?.present).toBe(false);
    expect(repo.version(tenant, record.id.value)).toBe(1);
    expect(journal.history(tenant, 'attendance', record.id.value)).toEqual([]);
    await unit.write(write);
    const history = journal.history(tenant, 'attendance', record.id.value);
    history[0].after.present = false;
    expect(journal.history(tenant, 'attendance', record.id.value)[0].after.present).toBe(
      true
    );
    expect(journal.history(randomUUID(), 'attendance', record.id.value)).toEqual([]);
    expect((await repo.find(tenant, record.id.value))?.student).toBe(record.student);
  });
  it('EDGE CASES: a failed occurrence publication does not expose a partial snapshot', async () => {
    const database = new MemoryDatabase();
    const unit = new MemoryUnitOfWork(database);
    const occurrences = new MemoryAcademicOccurrenceRepository(database);
    const marks = new MemoryAttendanceRepository(undefined, database);
    const input = props();
    const participant = { attemptId: randomUUID(), studentId: input.student };
    const occurrence = declareAcademicOccurrence({
      id: randomUUID(),
      lessonId: input.lesson,
      occurredOn: '2026-10-19',
      meetingId: randomUUID(),
      weekday: 'monday',
      startMinute: 480,
      endMinute: 540,
      state: 'realized',
      eligibleParticipants: [participant],
    });
    const mark = new Attendance({ ...input, realizedOccurrenceId: occurrence.id });
    await expect(
      unit.write(async () => {
        occurrences.save(tenant, occurrence);
        await marks.create(tenant, mark);
        throw new Error('failed publication');
      })
    ).rejects.toThrow('failed publication');
    expect(occurrences.find(tenant, occurrence.id)).toBeUndefined();
    expect(await marks.find(tenant, mark.id.value)).toBeNull();
    await unit.write(async () => {
      occurrences.save(tenant, occurrence);
      await marks.create(tenant, mark);
    });
    expect(occurrences.find(tenant, occurrence.id)?.eligibleParticipants).toEqual([
      participant,
    ]);
    expect(occurrences.find(randomUUID(), occurrence.id)).toBeUndefined();
    expect((await marks.find(tenant, mark.id.value))?.realizedOccurrenceId).toBe(
      occurrence.id
    );
  });
});
