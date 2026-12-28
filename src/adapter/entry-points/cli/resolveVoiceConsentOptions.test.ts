import { resolveVoiceConsentOptions } from './resolveVoiceConsentOptions';

describe('resolveVoiceConsentOptions', () => {
  it('resolves mode-off and valid mode-on combinations', () => {
    const cases = [
      {
        name: 'mode off with no inputs',
        input: {
          voiceConsentMode: false,
          voiceConsentAllowed: false,
          costLimitUsd: null,
        },
        expected: { enabled: false },
      },
      {
        name: 'mode off ignores a disallowed account and an invalid limit',
        input: {
          voiceConsentMode: false,
          voiceConsentAllowed: false,
          costLimitUsd: '-1',
        },
        expected: { enabled: false },
      },
      {
        name: 'mode on with an allowed account and a numeric limit',
        input: {
          voiceConsentMode: true,
          voiceConsentAllowed: true,
          costLimitUsd: '1.25',
        },
        expected: { enabled: true, costLimitUsd: 1.25 },
      },
    ] as const;
    for (const testCase of cases) {
      expect(resolveVoiceConsentOptions(testCase.input)).toEqual(
        testCase.expected,
      );
    }
  });

  it('requires an allowed account when mode is on', () => {
    expect(() =>
      resolveVoiceConsentOptions({
        voiceConsentMode: true,
        voiceConsentAllowed: false,
        costLimitUsd: '1',
      }),
    ).toThrow(Error);
  });

  it('requires a positive finite cost limit when mode is on', () => {
    const values = [null, '', '0', '-1', 'NaN', 'Infinity'];
    for (const costLimitUsd of values) {
      expect(() =>
        resolveVoiceConsentOptions({
          voiceConsentMode: true,
          voiceConsentAllowed: true,
          costLimitUsd,
        }),
      ).toThrow(Error);
    }
  });
});
