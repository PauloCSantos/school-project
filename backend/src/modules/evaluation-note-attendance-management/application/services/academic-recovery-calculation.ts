import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import type { AcademicRecovery } from '../../domain/entity/academic-recovery.entity';

export type RecoveryContribution = Readonly<{
  evaluationId: string;
  maximum: AcademicDecimal;
  points: AcademicRatio;
  exactPoints: AcademicRatio;
  source: 'local' | 'origin';
}>;

type RecoveryBase = Readonly<{
  ceiling: AcademicDecimal;
  contributions: readonly RecoveryContribution[];
}>;

type RecoveryInput = Readonly<{
  mode: AcademicRecovery['mode'];
  maximum: AcademicDecimal;
  score: AcademicDecimal;
  targetEvaluationId?: string;
}>;

type RecoveryCandidate = Readonly<{
  targetEvaluationId?: string;
  convertedScore: AcademicDecimal;
  final: AcademicDecimal;
}>;

function sum(contributions: readonly RecoveryContribution[]): AcademicRatio {
  return contributions.reduce(
    (total, contribution) => total.add(contribution.points),
    AcademicRatio.fromFraction(0n, 1n)
  );
}

function replaceLowest(
  base: RecoveryBase,
  proportion: AcademicRatio,
  target: RecoveryContribution
): RecoveryCandidate {
  const exact = proportion.multiply(target.maximum.toRatio());
  const convertedScore = exact.publish();
  const replacement = target.source === 'origin' ? exact : convertedScore.toRatio();
  const final =
    replacement.compare(target.points) > 0
      ? sum(base.contributions.filter(row => row !== target)).add(replacement)
      : sum(base.contributions);
  return {
    targetEvaluationId: target.evaluationId,
    convertedScore,
    final: final.publish(),
  };
}

export function calculateRecovery(
  base: RecoveryBase,
  input: RecoveryInput
): RecoveryCandidate | undefined {
  const proportion = input.score.toRatio().divide(input.maximum.toRatio());
  if (input.mode === 'replace_final') {
    const convertedScore = proportion.multiply(base.ceiling.toRatio()).publish();
    const regularFinal = sum(base.contributions).publish();
    return {
      convertedScore,
      final: convertedScore.compare(regularFinal) > 0 ? convertedScore : regularFinal,
    };
  }

  if (input.targetEvaluationId) {
    const target = base.contributions.find(
      row => row.evaluationId === input.targetEvaluationId
    );
    return target && replaceLowest(base, proportion, target);
  }

  let lowest: AcademicRatio | undefined;
  let best: RecoveryCandidate | undefined;
  for (const target of base.contributions) {
    const ratio = target.exactPoints.divide(target.maximum.toRatio());
    const order = lowest ? ratio.compare(lowest) : -1;
    if (order > 0) continue;

    const candidate = replaceLowest(base, proportion, target);
    const finalOrder = best ? candidate.final.compare(best.final) : 1;
    if (
      order < 0 ||
      finalOrder > 0 ||
      (finalOrder === 0 && target.evaluationId < best!.targetEvaluationId!)
    ) {
      lowest = ratio;
      best = candidate;
    }
  }
  return best;
}
