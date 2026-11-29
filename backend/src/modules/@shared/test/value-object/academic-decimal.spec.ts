import {
  AcademicDecimal,
  AcademicRatio,
} from '../../domain/value-object/academic-decimal.value-object';

describe('AcademicDecimal', () => {
  it('keeps exact periodic intermediates across composition', () => {
    const third = AcademicRatio.fromFraction(1n, 3n);
    const total = third.add(third).add(third);
    expect(total.publish().toString()).toBe('1.00');
    expect(third.multiply(total).compare(third)).toBe(0);
    expect(total.divide(third).publish().toString()).toBe('3.00');
    expect(() => total.divide(AcademicRatio.fromFraction(0n, 1n))).toThrow(RangeError);
  });

  it('compares exact recovery ratios without rounding a tie', () => {
    const smaller = AcademicRatio.fromFraction(8_949n, 10_001n);
    const larger = AcademicRatio.fromFraction(8_949n, 10_000n);
    expect(smaller.publish().toString()).toBe('0.89');
    expect(larger.publish().toString()).toBe('0.89');
    expect(smaller.compare(larger)).toBe(-1);
  });

  it('serializes the supported exact string without exposing coefficients', () => {
    const decimal = AcademicDecimal.parse('999999999999.123456789012');
    expect(JSON.stringify({ decimal })).toBe('{"decimal":"999999999999.123456789012"}');
    expect(AcademicDecimal.parse('0.90').compare(AcademicDecimal.parse('0.9'))).toBe(0);
  });

  it.each([
    '',
    '00.1',
    '.9',
    '1.',
    '1e2',
    '-0',
    '+0',
    '0,5',
    '1\n',
    ' 1',
    '1000000000000',
    '0.1234567890123',
    'Infinity',
  ])('rejects noncanonical or unsupported decimal %j', input => {
    expect(() => AcademicDecimal.parse(input)).toThrow(RangeError);
  });
});
