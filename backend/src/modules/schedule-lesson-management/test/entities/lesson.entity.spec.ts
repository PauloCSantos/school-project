import { randomUUID } from 'crypto';
import Lesson from '../../domain/entity/lesson.entity';
import MemoryLessonRepository from '../../infrastructure/repositories/memory-repository/lesson.repository';

describe('D-035 lesson meetings and snapshot regression', () => {
  it('preserves explicit IDs and pair uniqueness independently from legacy arrays', () => {
    const first = { id: randomUUID(), weekday: 'monday' as const, startTime: '08:00' };
    const e = new Lesson({
      name: 'A',
      duration: 60,
      teacher: randomUUID(),
      subject: randomUUID(),
      semester: 1,
      studentsList: [],
      days: ['mon', 'tue'],
      times: ['08:00', '10:00'],
      meetings: [first],
    });
    e.addMeeting({ id: randomUUID(), weekday: 'monday', startTime: '10:00' });
    e.addMeeting({ id: randomUUID(), weekday: 'tuesday', startTime: '08:00' });
    expect(() => e.addMeeting({ ...first, id: randomUUID() })).toThrow('already exists');
    expect(e.meetings).toHaveLength(3);
    expect(e.days).toEqual(['mon', 'tue']);
    e.meetings[0].startTime = '23:00';
    expect(e.meetings[0]).toEqual(first);
    expect(e.removeMeeting(first.id)).toBe(true);
    expect(e.meetings).toHaveLength(2);
    expect(e.removeMeeting(first.id)).toBe(false);
  });
  it('NFR-003: constructing/persisting/reading does not share mutable student/day/time arrays', async () => {
    const students = [randomUUID()],
      days: DayOfWeek[] = ['mon'],
      times: Hour[] = ['08:00'];
    const e = new Lesson({
      name: 'Aula',
      duration: 60,
      teacher: randomUUID(),
      subject: randomUUID(),
      semester: 1,
      studentsList: students,
      days,
      times,
    });
    students.push(randomUUID());
    days.push('tue');
    times.push('10:00');
    expect(e.studentsList).toHaveLength(1);
    expect(e.days).toEqual(['mon']);
    expect(e.times).toEqual(['08:00']);
    // REGRESSION: exposed collections must not bypass aggregate validation.
    e.studentsList.push(randomUUID());
    e.days.push('fri');
    e.times.push('17:00');
    expect(e.studentsList).toEqual(students.slice(0, 1));
    expect(e.days).toEqual(['mon']);
    expect(e.times).toEqual(['08:00']);
    const repository = new MemoryLessonRepository();
    await repository.create('tenant', e);
    e.addStudent(randomUUID());
    e.addDay('wed');
    e.addTime('12:00');
    const first = (await repository.find('tenant', e.id.value))!;
    expect(first.studentsList).toHaveLength(1);
    expect(first.days).toEqual(['mon']);
    expect(first.times).toEqual(['08:00']);
    first.addStudent(randomUUID());
    first.addDay('fri');
    first.addTime('14:00');
    const second = (await repository.find('tenant', e.id.value))!;
    expect(second.studentsList).toHaveLength(1);
    expect(second.days).toEqual(['mon']);
    expect(second.times).toEqual(['08:00']);
  });
});
