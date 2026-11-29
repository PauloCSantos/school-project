type Weekday =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';

export type AcademicOccurrenceState = 'realized' | 'cancelled';

export type AcademicOccurrenceParticipant = Readonly<{
  attemptId: string;
  studentId: string;
}>;

/** The published meeting is immutable even when the current agenda changes. */
export type RealizedAcademicOccurrence = Readonly<{
  id: string;
  version: number;
  lessonId: string;
  occurredOn: string;
  meetingId: string;
  weekday: Weekday;
  startMinute: number;
  endMinute: number;
  state: AcademicOccurrenceState;
  coverageVersion: number;
}>;

export type AcademicOccurrenceSnapshot = RealizedAcademicOccurrence &
  Readonly<{ eligibleParticipants: readonly AcademicOccurrenceParticipant[] }>;

export function declareAcademicOccurrence(
  attributes: Omit<AcademicOccurrenceSnapshot, 'version' | 'coverageVersion'>
): AcademicOccurrenceSnapshot {
  return { ...attributes, version: 1, coverageVersion: 1 };
}

export function changeAcademicOccurrenceState(
  occurrence: AcademicOccurrenceSnapshot,
  state: AcademicOccurrenceState
): AcademicOccurrenceSnapshot {
  return { ...occurrence, state, version: occurrence.version + 1 };
}
