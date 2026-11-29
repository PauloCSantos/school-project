/** The unrounded value of a nonnegative academic amount or proportion. */
export class AcademicRatio {
  private constructor(
    private readonly numerator: bigint,
    private readonly denominator: bigint
  ) {}

  static fromFraction(numerator: bigint, denominator: bigint): AcademicRatio {
    if (numerator < 0n || denominator <= 0n)
      throw new RangeError('Invalid academic ratio');

    let divisor = denominator;
    let remainder = numerator % denominator;
    while (remainder !== 0n) {
      [divisor, remainder] = [remainder, divisor % remainder];
    }
    return new AcademicRatio(numerator / divisor, denominator / divisor);
  }

  add(other: AcademicRatio): AcademicRatio {
    return AcademicRatio.fromFraction(
      this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator
    );
  }

  multiply(other: AcademicRatio): AcademicRatio {
    return AcademicRatio.fromFraction(
      this.numerator * other.numerator,
      this.denominator * other.denominator
    );
  }

  divide(other: AcademicRatio): AcademicRatio {
    return AcademicRatio.fromFraction(
      this.numerator * other.denominator,
      this.denominator * other.numerator
    );
  }

  compare(other: AcademicRatio): number {
    const difference =
      this.numerator * other.denominator - other.numerator * this.denominator;
    if (difference === 0n) return 0;
    return difference < 0n ? -1 : 1;
  }

  /** The published grade or percentage. Intermediates stay exact. */
  publish(): AcademicDecimal {
    const numerator = this.numerator * 100n;
    const cents = numerator / this.denominator;
    const roundsUp = (numerator % this.denominator) * 2n >= this.denominator;
    return AcademicDecimal.parse(formatDecimal(cents + (roundsUp ? 1n : 0n), 2));
  }
}

const decimalPattern = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,12}))?$/;

function formatDecimal(coefficient: bigint, scale: number): string {
  const digits = String(coefficient).padStart(scale + 1, '0');
  if (scale === 0) return digits;
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

/** Exact finite decimal at the public AcademicDecimal boundary. */
export class AcademicDecimal {
  private constructor(
    private readonly coefficient: bigint,
    private readonly scale: number
  ) {}

  static parse(input: string): AcademicDecimal {
    const match = typeof input === 'string' && decimalPattern.exec(input);
    if (!match || match[0] !== input) throw new RangeError('Invalid academic decimal');

    const fraction = match[2] ?? '';
    return new AcademicDecimal(BigInt(match[1] + fraction), fraction.length);
  }

  toRatio(): AcademicRatio {
    return AcademicRatio.fromFraction(this.coefficient, 10n ** BigInt(this.scale));
  }

  compare(other: AcademicDecimal): number {
    return this.toRatio().compare(other.toRatio());
  }

  publish(): AcademicDecimal {
    return this.toRatio().publish();
  }

  toString(): string {
    return formatDecimal(this.coefficient, this.scale);
  }

  toJSON(): string {
    return this.toString();
  }
}
