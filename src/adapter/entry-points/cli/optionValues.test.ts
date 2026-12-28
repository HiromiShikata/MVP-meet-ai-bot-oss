import {
  parseBooleanOptionValue,
  parseNonNegativeIntegerOptionValue,
} from './optionValues';

describe('parseBooleanOptionValue', () => {
  it.each([
    { value: true, expected: true },
    { value: ' true ', expected: true },
    { value: '1', expected: true },
    { value: 'YeS', expected: true },
    { value: 'on', expected: true },
    { value: 'false', expected: false },
    { value: '0', expected: false },
    { value: ' NO ', expected: false },
    { value: 'Off', expected: false },
  ])('parses $value as $expected', ({ value, expected }) => {
    expect(parseBooleanOptionValue('--require-existing-device', value)).toBe(
      expected,
    );
  });

  it.each(['ture', '', 'maybe'])('rejects invalid value %j', (value) => {
    expect(() =>
      parseBooleanOptionValue('--require-existing-device', value),
    ).toThrow(new RegExp(`--require-existing-device.*${value}`));
  });
});

describe('parseNonNegativeIntegerOptionValue', () => {
  it.each([
    { value: true, expected: null },
    { value: '0', expected: 0 },
    { value: ' 42 ', expected: 42 },
    { value: '9007199254740991', expected: Number.MAX_SAFE_INTEGER },
  ])('parses $value', ({ value, expected }) => {
    if (expected === null) {
      expect(() =>
        parseNonNegativeIntegerOptionValue('--max-duration-ms', value),
      ).toThrow(/--max-duration-ms/);
      return;
    }
    expect(parseNonNegativeIntegerOptionValue('--max-duration-ms', value)).toBe(
      expected,
    );
  });

  it.each(['1h', '-5', '1.5', '', 'NaN', '1e3', '9007199254740992'])(
    'rejects invalid value %j',
    (value) => {
      expect(() =>
        parseNonNegativeIntegerOptionValue('--max-duration-ms', value),
      ).toThrow(new RegExp(`--max-duration-ms.*${value}`));
    },
  );
});
