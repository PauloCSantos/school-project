export type EvaluationApplication =
  | Readonly<{ status: 'planned'; assessedOn: string }>
  | Readonly<{
      status: 'applied';
      assessedOn: string;
      appliedAt: string;
      confirmedAt: string;
    }>;

export function isCivilDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseInstant(value: string) {
  const match =
    /^(\d{4}-\d{2}-\d{2})[Tt]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d+))?([Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value
    );
  if (!match || match[0] !== value || !isCivilDate(match[1]) || match[4] === '-00:00')
    return undefined;
  const [, civilDate, time, fraction = '', offset] = match;
  return {
    civilDate,
    seconds: Date.parse(civilDate + 'T' + time + offset.toUpperCase()) / 1000,
    fraction: fraction.replace(/0+$/, ''),
  };
}

/** Compare complete instants without truncating an offset timestamp to milliseconds. */
export function atOrBefore(actual: string, limit: string): boolean {
  const first = parseInstant(actual);
  const second = parseInstant(limit);
  if (!first || !second) return false;
  if (first.seconds !== second.seconds) return first.seconds < second.seconds;
  return first.fraction <= second.fraction;
}

export function isValidApplicationInstant(
  appliedAt: unknown,
  assessedOn: string,
  now: string
): appliedAt is string {
  return (
    typeof appliedAt === 'string' &&
    parseInstant(appliedAt)?.civilDate === assessedOn &&
    atOrBefore(appliedAt, now)
  );
}

export function isRequiredAfterWithdrawal(
  assessment: { assessedOn: string; appliedAt: string },
  from: string,
  through: string,
  withdrawnAt: string
): boolean {
  return (
    assessment.assessedOn >= from &&
    assessment.assessedOn <= through &&
    atOrBefore(assessment.appliedAt, withdrawnAt)
  );
}
