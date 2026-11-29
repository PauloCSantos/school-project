type Value = string | Map<string, Value> | undefined;
type Container = {
  kind: 'object' | 'array';
  children: Map<string, Value>;
  index: number;
};

function pointerKey(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** A pointer lookup walks only its own path. Materialize paths only for iteration. */
class NumberLexemeMap implements ReadonlyMap<string, string> {
  constructor(private readonly root: Value) {}

  get(pointer: string): string | undefined {
    if (pointer && !pointer.startsWith('/')) return undefined;
    let value = this.root;
    for (const segment of pointer ? pointer.slice(1).split('/') : []) {
      if (!(value instanceof Map) || /~(?![01])/.test(segment)) return undefined;
      value = value.get(segment.replace(/~1/g, '/').replace(/~0/g, '~'));
    }
    return typeof value === 'string' ? value : undefined;
  }

  get size(): number {
    let count = 0;
    for (const _value of this.values()) count++;
    return count;
  }

  has(pointer: string): boolean {
    return this.get(pointer) !== undefined;
  }

  *entries(): IterableIterator<[string, string]> {
    const remaining: { path: string; value: Value }[] = [{ path: '', value: this.root }];
    while (remaining.length > 0) {
      const current = remaining.pop()!;
      if (typeof current.value === 'string') yield [current.path, current.value];
      else if (current.value) {
        for (const [key, value] of current.value) {
          if (value !== undefined) {
            remaining.push({ path: `${current.path}/${pointerKey(key)}`, value });
          }
        }
      }
    }
  }

  [Symbol.iterator](): IterableIterator<[string, string]> {
    return this.entries();
  }

  *keys(): IterableIterator<string> {
    for (const [key] of this.entries()) yield key;
  }

  *values(): IterableIterator<string> {
    for (const [, value] of this.entries()) yield value;
  }

  forEach(
    callback: (value: string, key: string, map: ReadonlyMap<string, string>) => void,
    thisArg?: unknown
  ): void {
    for (const [key, value] of this.entries()) callback.call(thisArg, value, key, this);
  }
}

/** Scans JSON already accepted by the HTTP parser. Numeric leaves retain their source text. */
export function jsonNumberLexemes(json: string): ReadonlyMap<string, string> {
  let cursor = 0;
  const stack: Container[] = [];
  const numberToken = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;

  function skipWhitespace(): void {
    while (' \r\n\t'.includes(json[cursor] ?? '\0')) cursor++;
  }

  function scanString(): string {
    const start = cursor++;
    while (cursor < json.length) {
      const character = json[cursor++];
      if (character === '"') return json.slice(start, cursor);
      if (character === '\\') cursor++;
    }
    throw new SyntaxError('Unclosed JSON string');
  }

  function scanValue(): Value {
    skipWhitespace();
    switch (json[cursor]) {
      case '{':
      case '[': {
        const kind = json[cursor++] === '{' ? 'object' : 'array';
        const children = new Map<string, Value>();
        stack.push({ kind, children, index: 0 });
        return children;
      }
      case '"':
        scanString();
        return undefined;
      case 't':
      case 'n':
        cursor += 4;
        return undefined;
      case 'f':
        cursor += 5;
        return undefined;
      default: {
        numberToken.lastIndex = cursor;
        const token = numberToken.exec(json);
        if (!token) throw new SyntaxError('Expected JSON value');
        cursor = numberToken.lastIndex;
        return token[0];
      }
    }
  }

  const root = scanValue();
  while (stack.length > 0) {
    const parent = stack[stack.length - 1];
    skipWhitespace();
    const separator = json[cursor];
    if (separator === '}' || separator === ']') {
      cursor++;
      stack.pop();
      continue;
    }
    if (separator === ',') {
      cursor++;
      skipWhitespace();
    }

    const key = parent.kind === 'object' ? readObjectKey() : String(parent.index++);
    // The last occurrence controls both the value and the entire subtree.
    parent.children.set(key, scanValue());
  }

  function readObjectKey(): string {
    const key: string = JSON.parse(scanString());
    skipWhitespace();
    cursor++;
    return key;
  }

  return new NumberLexemeMap(root);
}
import { AcademicDecimal } from '../../domain/value-object/academic-decimal.value-object';
import { ErrorKindEnum } from '../../enums/enums';
import { AppError } from '../../errors/errors';

/** For context-authorized R1.2 fields only. Numeric input needs a verified source token. */
export function linkedAcademicDecimal(
  value: unknown,
  path: string,
  lexemes?: ReadonlyMap<string, string>
): string {
  const input =
    typeof value === 'string'
      ? value
      : typeof value === 'number'
        ? lexemes?.get(path)
        : undefined;
  if (input !== undefined) {
    try {
      return AcademicDecimal.parse(input).toString();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  throw new AppError(
    ErrorKindEnum.VALIDATION,
    'DECIMAL_RANGE',
    'Valor decimal fora dos limites aceitos.'
  );
}
