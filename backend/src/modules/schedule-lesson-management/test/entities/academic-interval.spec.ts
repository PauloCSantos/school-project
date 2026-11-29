import { academicMeetingOptions } from '../../application/services/academic-meeting-options.service';
import {
  academicInterval,
  academicIntervalsOverlap,
} from '../../domain/value-object/academic-interval.value-object';

describe('Academic meeting intervals', () => {
  const monday = { startsOn: '2026-02-02', endsOn: '2026-02-02' };
  const tuesday = { startsOn: '2026-02-03', endsOn: '2026-02-03' };
  const first = academicInterval('monday', '18:00', 60)!;

  it('permits an endpoint at midnight but rejects crossing it and invalid times', () => {
    expect(academicInterval('monday', '23:00', 60)?.endMinute).toBe(1440);
    expect(academicInterval('monday', '23:00', 61)).toBeUndefined();
    expect(academicInterval('monday', '24:00', 20)).toBeUndefined();
    expect(academicInterval('monday', '10:00', 0)).toBeUndefined();
  });

  it('permits consecutive intervals and detects partial overlap on a common occurrence', () => {
    const consecutive = academicInterval('monday', '19:00', 60)!;
    const overlapping = academicInterval('monday', '18:45', 60)!;
    expect(academicIntervalsOverlap(first, monday, consecutive, monday)).toBe(false);
    expect(academicIntervalsOverlap(first, monday, overlapping, monday)).toBe(true);
    expect(academicIntervalsOverlap(first, monday, overlapping, tuesday)).toBe(false);
    expect(academicIntervalsOverlap(first, tuesday, overlapping, tuesday)).toBe(false);
  });
});

describe('Academic meeting options', () => {
  it('intersects three ranges and excludes only occupations on a shared civil occurrence', () => {
    const dates = { startsOn: '2026-03-02', endsOn: '2026-03-08' };
    const occupied = [
      {
        lessonId: 'past',
        interval: academicInterval('monday', '08:00', 30)!,
        dates: { startsOn: '2026-02-01', endsOn: '2026-03-01' },
      },
      { lessonId: 'edited', interval: academicInterval('monday', '08:01', 30)!, dates },
    ];
    const shifts = [
      { startMinute: 450, endMinute: 530 },
      { startMinute: 480, endMinute: 520 },
      { startMinute: 470, endMinute: 511 },
    ];
    const slots = academicMeetingOptions(30, shifts, [dates], occupied, 'edited');
    expect(slots.filter(slot => slot.weekday === 'monday')).toEqual([
      { weekday: 'monday', startMinute: 480, endMinute: 510 },
      { weekday: 'monday', startMinute: 481, endMinute: 511 },
    ]);
    expect(academicMeetingOptions(32, shifts, [dates], occupied)).toEqual([]);
  });
});
