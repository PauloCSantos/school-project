const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;
type Weekday = (typeof weekdays)[number];

export type CivilDateRange = Readonly<{ startsOn: string; endsOn: string }>;
export type AcademicInterval = Readonly<{
  weekday: Weekday;
  startMinute: number;
  endMinute: number;
}>;

export function academicInterval(
  weekday: Weekday,
  clock: string,
  duration: number
): AcademicInterval | undefined {
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(clock)) return undefined;
  const [hour, minute] = clock.split(':').map(Number);
  const startMinute = hour * 60 + minute;
  const endMinute = startMinute + duration;
  if (!Number.isInteger(duration) || duration < 1 || endMinute > 1440) return undefined;
  return { weekday, startMinute, endMinute };
}

export function academicIntervalsOverlap(
  first: AcademicInterval,
  firstDates: CivilDateRange,
  second: AcademicInterval,
  secondDates: CivilDateRange
): boolean {
  if (
    first.weekday !== second.weekday ||
    first.startMinute >= second.endMinute ||
    second.startMinute >= first.endMinute
  )
    return false;
  const startsOn =
    firstDates.startsOn > secondDates.startsOn
      ? firstDates.startsOn
      : secondDates.startsOn;
  const endsOn =
    firstDates.endsOn < secondDates.endsOn ? firstDates.endsOn : secondDates.endsOn;
  if (startsOn > endsOn) return false;

  const date = new Date(startsOn + 'T00:00:00Z');
  const offset = (weekdays.indexOf(first.weekday) - date.getUTCDay() + 7) % 7;
  date.setUTCDate(date.getUTCDate() + offset);
  return date <= new Date(endsOn + 'T00:00:00Z');
}
