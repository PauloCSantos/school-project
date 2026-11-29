import { isAlpha } from '@/modules/@shared/utils/validations';

describe('FEAT-003 REGRESSION — Portuguese personal and academic data', () => {
  it.each(['João', 'Conceição', 'Matemática', 'Administração', 'Pós doutorado', 'João'])(
    'accepts alphabetic Unicode text: %s',
    value => {
      expect(isAlpha(value)).toBe(true);
    }
  );
  it.each(['J0hn', '123', 'Ana@'])(
    'continues rejecting nonalphabetic data: %s',
    value => {
      expect(isAlpha(value)).toBe(false);
    }
  );
});
