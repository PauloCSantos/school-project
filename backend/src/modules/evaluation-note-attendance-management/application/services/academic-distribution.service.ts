import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type { AcademicDistribution, AcademicPolicy } from '../public';

type EvaluationMaximum = AcademicDistribution['evaluations'][number];
type OfferingCriteria = Readonly<{ id: string; version: number; policy: AcademicPolicy }>;

const zero = AcademicRatio.fromFraction(0n, 1n);

export function academicDecimal(input: string | undefined): AcademicDecimal {
  try {
    if (input === undefined) throw new RangeError('Missing decimal');
    return AcademicDecimal.parse(input);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new AppError(
      ErrorKindEnum.VALIDATION,
      'DECIMAL_RANGE',
      'Valor fora do formato decimal aceito.'
    );
  }
}

export function academicMaximum(input: string | undefined): AcademicDecimal {
  const maximum = academicDecimal(input);
  if (
    !/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(input!) ||
    maximum.toRatio().compare(zero) <= 0
  ) {
    throw new AppError(
      ErrorKindEnum.VALIDATION,
      'DECIMAL_RANGE',
      'O máximo precisa ser positivo e ter até duas casas decimais.'
    );
  }
  return maximum;
}

export function distribution(
  lessonId: string,
  gradeCeiling: string,
  evaluations: readonly EvaluationMaximum[],
  offerings: readonly OfferingCriteria[]
): AcademicDistribution {
  const ceiling = academicMaximum(gradeCeiling);
  const total = evaluations.reduce(
    (sum, evaluation) => sum.add(academicMaximum(evaluation.maximum).toRatio()),
    zero
  );
  const compared = total.compare(ceiling.toRatio());
  if (compared > 0) {
    throw new AppError(
      ErrorKindEnum.VALIDATION,
      'DISTRIBUTION_EXCEEDS_CEILING',
      'A soma dos máximos excede o teto histórico da nota.'
    );
  }
  return {
    lessonId,
    gradeCeiling: ceiling.toString(),
    regularMaximumTotal: total.publish().toString(),
    complete: compared === 0,
    evaluations,
    offerings: offerings.map(({ id, version, policy }) => ({
      offeringId: id,
      version,
      ...(policy.requireGrade && policy.minimumGradePercent !== undefined
        ? { minimumGradePercent: policy.minimumGradePercent }
        : {}),
      ...(policy.requireAttendance && policy.minimumAttendancePercent !== undefined
        ? { minimumAttendancePercent: policy.minimumAttendancePercent }
        : {}),
    })),
  };
}

export function rescaledGrade(
  score: AcademicDecimal,
  previousMaximum: AcademicDecimal,
  nextMaximum: AcademicDecimal
): AcademicDecimal {
  return score
    .toRatio()
    .multiply(nextMaximum.toRatio())
    .divide(previousMaximum.toRatio())
    .publish();
}
