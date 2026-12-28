import {
  GPT_LIVE_CONVERSATION_USD_PER_MINUTE,
  VOICE_SESSION_CLOSE_MARGIN_SECONDS,
  VoiceSessionCostDecideUseCase,
} from './VoiceSessionCostDecideUseCase';

describe('VoiceSessionCostDecideUseCase', () => {
  it('decides whether to continue or close from billed seconds and the limit', () => {
    const useCase = new VoiceSessionCostDecideUseCase();
    const marginUsd =
      (VOICE_SESSION_CLOSE_MARGIN_SECONDS / 60) *
      GPT_LIVE_CONVERSATION_USD_PER_MINUTE;
    const cases = [
      {
        name: 'well below the limit',
        billedSeconds: 60,
        limitUsd: 1,
        type: 'continue',
      },
      {
        name: 'exactly at the margin boundary',
        billedSeconds: 60,
        limitUsd: 0.05 + marginUsd,
        type: 'close',
      },
      {
        name: 'above the limit',
        billedSeconds: 120,
        limitUsd: 0.1,
        type: 'close',
      },
    ] as const;
    for (const testCase of cases) {
      expect(
        useCase.run({
          billedSeconds: testCase.billedSeconds,
          limitUsd: testCase.limitUsd,
        }),
      ).toEqual({
        type: testCase.type,
        estimatedUsd:
          (testCase.billedSeconds / 60) * GPT_LIVE_CONVERSATION_USD_PER_MINUTE,
      });
    }
  });

  it('rejects invalid billed seconds and limits', () => {
    const useCase = new VoiceSessionCostDecideUseCase();
    const cases = [
      { billedSeconds: -1, limitUsd: 1 },
      { billedSeconds: Number.NaN, limitUsd: 1 },
      { billedSeconds: 1, limitUsd: 0 },
      { billedSeconds: 1, limitUsd: -1 },
      { billedSeconds: 1, limitUsd: Number.NaN },
      { billedSeconds: 1, limitUsd: Number.POSITIVE_INFINITY },
    ];
    for (const input of cases) {
      expect(() => useCase.run(input)).toThrow(Error);
    }
  });
});
