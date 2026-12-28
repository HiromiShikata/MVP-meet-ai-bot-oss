import { RecordingStopDecideUseCase } from './RecordingStopDecideUseCase';

describe('RecordingStopDecideUseCase meeting-ended condition', () => {
  it.each([
    [true, null, 'continue', null],
    [false, null, 'stop', 'meeting-ended'],
    [false, 1000, 'stop', 'hard-stop-reached'],
  ] as const)(
    'resolves stillInCall=%s with the required precedence',
    async (stillInCall, hardStopAtMs, action, reason) => {
      await expect(
        new RecordingStopDecideUseCase().run({
          nowMs: 1000,
          hardStopAtMs,
          aloneStopMs: 600000,
          lastOtherParticipantSeenAtMs: null,
          stillInCall,
        }),
      ).resolves.toEqual({ action, reason });
    },
  );
});
