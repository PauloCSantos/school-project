import {
  academicIntervalsOverlap,
  type AcademicInterval,
  type CivilDateRange,
} from '../../domain/value-object/academic-interval.value-object';

const weekdays: readonly AcademicInterval['weekday'][] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

type MinuteRange = Pick<AcademicInterval, 'startMinute' | 'endMinute'>;
export type DatedOccupation = {
  lessonId: string;
  interval: AcademicInterval;
  dates: CivilDateRange;
};

export function fitsAcademicShifts(
  interval: MinuteRange,
  shifts: readonly MinuteRange[]
): boolean {
  return (
    interval.startMinute >= 0 &&
    interval.endMinute <= 1440 &&
    interval.startMinute < interval.endMinute &&
    shifts.every(
      shift =>
        interval.startMinute >= shift.startMinute && interval.endMinute <= shift.endMinute
    )
  );
}

export function hasAcademicOccupation(
  interval: AcademicInterval,
  periods: readonly CivilDateRange[],
  occupied: readonly DatedOccupation[],
  lessonId?: string
): boolean {
  return occupied.some(
    peer =>
      peer.lessonId !== lessonId &&
      periods.some(dates =>
        academicIntervalsOverlap(interval, dates, peer.interval, peer.dates)
      )
  );
}

export function academicMeetingOptions(
  duration: number,
  shifts: readonly MinuteRange[],
  periods: readonly CivilDateRange[],
  occupied: readonly DatedOccupation[],
  lessonId?: string
): AcademicInterval[] {
  if (!Number.isInteger(duration) || duration < 1 || !shifts.length || !periods.length)
    return [];

  const start = Math.max(0, ...shifts.map(shift => shift.startMinute));
  const end = Math.min(1440, ...shifts.map(shift => shift.endMinute));
  const unique = new Map<string, DatedOccupation>();
  for (const peer of occupied) {
    if (peer.lessonId === lessonId) continue;
    const { weekday, startMinute, endMinute } = peer.interval;
    const { startsOn, endsOn } = peer.dates;
    unique.set(
      JSON.stringify([peer.lessonId, weekday, startMinute, endMinute, startsOn, endsOn]),
      peer
    );
  }

  const result: AcademicInterval[] = [];
  for (const weekday of weekdays) {
    const blocked = [...unique.values()].filter(
      peer =>
        peer.interval.weekday === weekday &&
        periods.some(dates =>
          academicIntervalsOverlap(peer.interval, dates, peer.interval, peer.dates)
        )
    );
    for (let startMinute = start; startMinute + duration <= end; startMinute++) {
      const endMinute = startMinute + duration;
      if (
        !blocked.some(
          ({ interval }) =>
            startMinute < interval.endMinute && interval.startMinute < endMinute
        )
      ) {
        result.push({ weekday, startMinute, endMinute });
      }
    }
  }
  return result;
}

export function weeklyIntervalsOverlap(
  a: AcademicInterval,
  b: AcademicInterval
): boolean {
  return (
    a.weekday === b.weekday && a.startMinute < b.endMinute && b.startMinute < a.endMinute
  );
}
