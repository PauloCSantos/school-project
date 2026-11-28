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

export function publishFinalWithinCeiling(
  total: AcademicRatio,
  ceiling: AcademicDecimal
): AcademicDecimal | null {
  // The ceiling is an exact number of cents. At half a cent above it, HALF_UP
  // publishes the next cent. Guard before publishing to bound the decimal value.
  const nextCentThreshold = ceiling.toRatio().add(AcademicRatio.fromFraction(1n, 200n));
  return total.compare(nextCentThreshold) < 0 ? total.publish() : null;
}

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
): RecoveryCandidate | undefined {
  const exact = proportion.multiply(target.maximum.toRatio());
  const convertedScore = exact.publish();
  const replacement = convertedScore.toRatio();
  const improvesExactOrigin =
    target.source !== 'origin' || exact.compare(target.exactPoints) > 0;
  const final =
    improvesExactOrigin && replacement.compare(target.points) > 0
      ? sum(base.contributions.filter(row => row !== target)).add(replacement)
      : sum(base.contributions);
  const publishedFinal = publishFinalWithinCeiling(final, base.ceiling);
  if (!publishedFinal) return undefined;
  return { targetEvaluationId: target.evaluationId, convertedScore, final: publishedFinal };
}

export function calculateRecovery(
  base: RecoveryBase,
  input: RecoveryInput
): RecoveryCandidate | undefined {
  const proportion = input.score.toRatio().divide(input.maximum.toRatio());
  if (input.mode === 'replace_final') {
    const regularFinal = publishFinalWithinCeiling(sum(base.contributions), base.ceiling);
    if (!regularFinal) return undefined;
    const convertedScore = proportion.multiply(base.ceiling.toRatio()).publish();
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

    if (order < 0) {
      lowest = ratio;
      best = undefined;
    }
    const candidate = replaceLowest(base, proportion, target);
    if (!candidate) continue;

    const finalOrder = best ? candidate.final.compare(best.final) : 1;
    if (
      finalOrder > 0 ||
      (finalOrder === 0 && target.evaluationId < best!.targetEvaluationId!)
    ) {
      best = candidate;
    }
  }
  return best;
}
