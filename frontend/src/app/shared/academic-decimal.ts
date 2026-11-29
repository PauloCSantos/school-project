export function academicDecimal(value: string): string | null {
  const normalized = value.trim().replace(',', '.');
  return /^(0|[1-9]\d{0,11})(\.\d{1,12})?$/.test(normalized) ? normalized : null;
}

export function academicScaleMaximum(value: string): string | null {
  const decimal = academicDecimal(value);
  if (decimal === null || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(decimal)) return null;
  return decimalUnits(decimal) > 0n ? decimal : null;
}

export function compareAcademicDecimals(first: string, second: string): number | null {
  const a = academicDecimal(first);
  const b = academicDecimal(second);
  if (a === null || b === null) return null;
  const left = decimalUnits(a);
  const right = decimalUnits(b);
  return left === right ? 0 : left < right ? -1 : 1;
}

const unitsPerCent = 10n ** 10n;

function decimalUnits(value: string): bigint {
  const [integer, fraction = ''] = value.split('.');
  return BigInt(integer + fraction.padEnd(12, '0'));
}

function halfUp(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return (numerator % denominator) * 2n >= denominator ? quotient + 1n : quotient;
}

export function academicDecimalCents(value: string): bigint | null {
  const decimal = academicDecimal(value);
  return decimal === null ? null : halfUp(decimalUnits(decimal), unitsPerCent);
}

export function formatAcademicCents(cents: bigint): string {
  return (cents / 100n).toString() + '.' + (cents % 100n).toString().padStart(2, '0');
}

export function previewConvertedGrade(
  score: string,
  oldMaximum: string,
  newMaximum: string,
): string | null {
  const current = academicDecimal(score);
  const before = academicScaleMaximum(oldMaximum);
  const after = academicScaleMaximum(newMaximum);
  if (current === null || before === null || after === null) return null;
  const cents = halfUp(
    decimalUnits(current) * decimalUnits(after),
    decimalUnits(before) * unitsPerCent,
  );
  return formatAcademicCents(cents);
}

export function previewProportionalGrade(
  score: string,
  originMaximum: string,
  destinationMaximum: string,
): string | null {
  const current = academicDecimal(score);
  const before = academicDecimal(originMaximum);
  const after = academicScaleMaximum(destinationMaximum);
  if (current === null || before === null || after === null) return null;

  const originUnits = decimalUnits(before);
  const scoreUnits = decimalUnits(current);
  if (originUnits === 0n || scoreUnits > originUnits) return null;

  const cents = halfUp(scoreUnits * decimalUnits(after), originUnits * unitsPerCent);
  return formatAcademicCents(cents);
}
