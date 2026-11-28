import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import {
  calculateRecovery,
  type RecoveryContribution,
} from '../../application/services/academic-recovery-calculation';

const decimal = AcademicDecimal.parse;
function contribution(
  evaluationId: string,
  maximum: string,
  ratio: AcademicRatio,
  source: RecoveryContribution['source'] = 'local'
): RecoveryContribution {
  return {
    evaluationId,
    maximum: decimal(maximum),
    points: ratio.multiply(decimal(maximum).toRatio()),
    exactPoints: ratio.multiply(decimal(maximum).toRatio()),
    source,
  };
}

const input = {
  mode: 'replace_lowest',
  maximum: decimal('100'),
  score: decimal('80'),
} as const;

describe('exact proportional recovery', () => {
  it('chooses the greatest resulting final when the lowest proportions tie across maxima', () => {
    const half = AcademicRatio.fromFraction(1n, 2n);
    const result = calculateRecovery(
      {
        ceiling: decimal('40'),
        contributions: [contribution('a', '10', half), contribution('z', '30', half)],
      },
      input
    );
    expect(result?.targetEvaluationId).toBe('z');
    expect(result?.final.toString()).toBe('29.00');
  });

  it('orders local scores by their exact proportion and sums the published scores', () => {
    const maximum = decimal('1');
    const points = decimal('0.89').toRatio();
    const result = calculateRecovery(
      {
        ceiling: decimal('2'),
        contributions: [
          {
            evaluationId: 'a',
            maximum,
            points,
            exactPoints: decimal('0.894').toRatio(),
            source: 'local',
          },
          {
            evaluationId: 'z',
            maximum,
            points,
            exactPoints: decimal('0.891').toRatio(),
            source: 'local',
          },
        ],
      },
      { ...input, score: decimal('100') }
    );
    expect(result?.targetEvaluationId).toBe('z');
    expect(result?.final.toString()).toBe('1.89');
  });

  it('breaks a tie on the published final by stable evaluation ID even if exact gains differ', () => {
    const half = AcademicRatio.fromFraction(1n, 2n);
    const result = calculateRecovery(
      {
        ceiling: decimal('0.03'),
        contributions: [
          contribution('z', '0.02', half, 'origin'),
          contribution('a', '0.01', half, 'origin'),
        ],
      },
      { ...input, score: decimal('55') }
    );
    expect(result?.targetEvaluationId).toBe('a');
    expect(result?.final.toString()).toBe('0.02');
  });

  it('uses the published replacement and exact retained origin points without retargeting history', () => {
    const oneThird = AcademicRatio.fromFraction(1n, 3n);
    const base = {
      ceiling: decimal('3.02'),
      contributions: [
        contribution('origin-a', '1.01', oneThird, 'origin'),
        contribution('origin-b', '1.01', oneThird, 'origin'),
        contribution('local', '1', AcademicRatio.fromFraction(2n, 3n)),
      ],
    };
    const result = calculateRecovery(base, {
      ...input,
      score: decimal('40'),
      targetEvaluationId: 'origin-b',
    });
    expect(result?.targetEvaluationId).toBe('origin-b');
    expect(result?.convertedScore.toString()).toBe('0.40');
    expect(result?.final.toString()).toBe('1.40');
    expect(
      calculateRecovery(base, { ...input, targetEvaluationId: 'missing' })
    ).toBeUndefined();
  });

  it.each([
    [99988n, '100.00'],
    [99990n, undefined],
  ])('checks the published ceiling for origin score %s / 100000', (origin, expected) => {
    const base = {
      ceiling: decimal('100'),
      contributions: [
        contribution('origin', '50', AcademicRatio.fromFraction(origin, 100000n), 'origin'),
        contribution('local', '50.01', AcademicRatio.fromFraction(1n, 1n)),
      ],
    };

    expect(
      calculateRecovery(base, { ...input, mode: 'replace_final' })?.final.toString()
    ).toBe(expected);
    expect(calculateRecovery(base, input)?.final.toString()).toBe(expected);
  });

  it('rejects an origin substitution above the full ceiling before decimal publication', () => {
    const base = {
      ceiling: decimal('999999999999.99'),
      contributions: [
        contribution('origin', '900000000000', AcademicRatio.fromFraction(1n, 2n), 'origin'),
        contribution('local', '500000000000', AcademicRatio.fromFraction(1n, 1n)),
      ],
    };
    expect(
      calculateRecovery(base, {
        ...input,
        score: decimal('100'),
        targetEvaluationId: 'origin',
      })
    ).toBeUndefined();
  });

  it.each([
    ['0.891', '0.89'],
    ['0.894', '0.89'],
    ['0.895', '0.90'],
    ['0.899', '0.90'],
  ])('publishes a proportional conversion of %s as %s', (score, expected) => {
    const result = calculateRecovery(
      {
        ceiling: decimal('10'),
        contributions: [contribution('only', '10', AcademicRatio.fromFraction(0n, 1n))],
      },
      { mode: 'replace_final', maximum: decimal('10'), score: decimal(score) }
    );
    expect(result?.final.toString()).toBe(expected);
  });
});
