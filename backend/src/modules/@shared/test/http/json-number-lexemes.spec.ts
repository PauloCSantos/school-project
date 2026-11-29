import { jsonNumberLexemes } from '../../infraestructure/http/json-number-lexemes';

describe('jsonNumberLexemes', () => {
  it('decodes object key escapes and escapes JSON Pointer segments', () => {
    const json = String.raw`{"a\u002Fb":[{"x~y": -0e+2}, {"𐐷": 1.25E-3}],"\\quote\"":0}`;
    const lexemes = jsonNumberLexemes(json);
    expect(new Map(lexemes)).toEqual(
      new Map([
        ['/a~1b/0/x~0y', '-0e+2'],
        ['/a~1b/1/𐐷', '1.25E-3'],
        ['/\\quote"', '0'],
      ])
    );
  });

  it('uses only the winning duplicate value and discards prior descendants', () => {
    const json = String.raw`{"old":{"x":4,"y":5},"old":{"z":7},"n":1,"\u006e":"2","n2":"0","n2":3}`;
    expect(new Map(jsonNumberLexemes(json))).toEqual(
      new Map([
        ['/old/z', '7'],
        ['/n2', '3'],
      ])
    );
  });

  it('ignores numeric-looking strings, JSON text and prototype-like property names', () => {
    const json = String.raw`{"text":"{ \"score\": 1 }","false":false,"skip":null,"__proto__":{"score":6}}`;
    expect(new Map(jsonNumberLexemes(json))).toEqual(
      new Map([['/__proto__/score', '6']])
    );
  });

  it('handles deep legal bodies without recursive calls', () => {
    const depth = 15_000;
    const json = '['.repeat(depth) + '1' + ']'.repeat(depth);
    expect(jsonNumberLexemes(json).get('/0'.repeat(depth))).toBe('1');
  });
});
