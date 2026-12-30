import { RecordingStopDecision } from '../entities/RecordingStopDecision';
import { RecordingStopDecideUseCase } from './RecordingStopDecideUseCase';

describe('RecordingStopDecideUseCase', () => {
  const useCase = new RecordingStopDecideUseCase();
  const aloneStopMs = 600000;

  it.each<
    [
      string,
      {
        nowMs: number;
        hardStopAtMs: number | null;
        lastOtherParticipantSeenAtMs: number | null;
        stillInCall: boolean;
      },
      RecordingStopDecision,
    ]
  >([
    [
      'continues when there is no hard stop and nobody has been seen',
      {
        nowMs: 1000000,
        hardStopAtMs: null,
        lastOtherParticipantSeenAtMs: null,
        stillInCall: true,
      },
      { action: 'continue', reason: null },
    ],
    [
      'continues before the hard stop',
      {
        nowMs: 999,
        hardStopAtMs: 1000,
        lastOtherParticipantSeenAtMs: null,
        stillInCall: true,
      },
      { action: 'continue', reason: null },
    ],
    [
      'stops exactly at the hard stop',
      {
        nowMs: 1000,
        hardStopAtMs: 1000,
        lastOtherParticipantSeenAtMs: null,
        stillInCall: true,
      },
      { action: 'stop', reason: 'hard-stop-reached' },
    ],
    [
      'stops after the hard stop',
      {
        nowMs: 5000,
        hardStopAtMs: 1000,
        lastOtherParticipantSeenAtMs: null,
        stillInCall: true,
      },
      { action: 'stop', reason: 'hard-stop-reached' },
    ],
    [
      'continues while others were seen less than aloneStopMs ago',
      {
        nowMs: 1000000 + aloneStopMs - 1,
        hardStopAtMs: null,
        lastOtherParticipantSeenAtMs: 1000000,
        stillInCall: true,
      },
      { action: 'continue', reason: null },
    ],
    [
      'stops exactly aloneStopMs after the last other participant was seen',
      {
        nowMs: 1000000 + aloneStopMs,
        hardStopAtMs: null,
        lastOtherParticipantSeenAtMs: 1000000,
        stillInCall: true,
      },
      { action: 'stop', reason: 'others-left' },
    ],
    [
      'stops long after the last other participant was seen',
      {
        nowMs: 1000000 + aloneStopMs * 3,
        hardStopAtMs: null,
        lastOtherParticipantSeenAtMs: 1000000,
        stillInCall: true,
      },
      { action: 'stop', reason: 'others-left' },
    ],
    [
      'the hard stop takes precedence when both conditions hold',
      {
        nowMs: 9000000,
        hardStopAtMs: 2000000,
        lastOtherParticipantSeenAtMs: 1000000,
        stillInCall: true,
      },
      { action: 'stop', reason: 'hard-stop-reached' },
    ],
    [
      'others-left applies when the hard stop is still in the future',
      {
        nowMs: 1000000 + aloneStopMs,
        hardStopAtMs: 99000000,
        lastOtherParticipantSeenAtMs: 1000000,
        stillInCall: true,
      },
      { action: 'stop', reason: 'others-left' },
    ],
  ])('%s', async (_name, input, expected) => {
    const decision = await useCase.run({ ...input, aloneStopMs });
    expect(decision).toEqual(expected);
  });

  it.each([
    [
      'continues before the closing greeting grace period',
      { nowMs: 10999, closingSpokenAtMs: 1000, otherParticipantCount: 0 },
      { action: 'continue', reason: null },
    ],
    [
      'stops after the closing greeting when alone',
      { nowMs: 11000, closingSpokenAtMs: 1000, otherParticipantCount: 0 },
      { action: 'stop', reason: 'closing-finished-and-alone' },
    ],
    [
      'does not use the closing reason while another participant remains',
      { nowMs: 11000, closingSpokenAtMs: 1000, otherParticipantCount: 1 },
      { action: 'continue', reason: null },
    ],
    [
      'stops within the closing grace period after participants leave later',
      {
        nowMs: 11000,
        closingSpokenAtMs: 1000,
        otherParticipantCount: null,
        lastOtherParticipantSeenAtMs: 5000,
      },
      { action: 'stop', reason: 'closing-finished-and-alone' },
    ],
    [
      'does not use the closing reason without a closing timestamp',
      { nowMs: 11000, closingSpokenAtMs: null, otherParticipantCount: 0 },
      { action: 'continue', reason: null },
    ],
  ])('%s', async (_name, input, expected) => {
    const decision = await useCase.run({
      nowMs: input.nowMs,
      hardStopAtMs: null,
      lastOtherParticipantSeenAtMs:
        'lastOtherParticipantSeenAtMs' in input
          ? input.lastOtherParticipantSeenAtMs
          : null,
      stillInCall: true,
      aloneStopMs,
      closingSpokenAtMs: input.closingSpokenAtMs,
      otherParticipantCount: input.otherParticipantCount,
    });
    expect(decision).toEqual(expected);
  });

  it.each([
    [
      'continues before the departure stop delay',
      12999,
      10000,
      3000,
      { action: 'continue', reason: null },
    ],
    [
      'stops when the departure stop delay has elapsed',
      13000,
      10000,
      3000,
      { action: 'stop', reason: 'others-left' },
    ],
    [
      'continues when the departure stop delay is disabled',
      13000,
      10000,
      null,
      { action: 'continue', reason: null },
    ],
  ])(
    '%s',
    async (
      _name,
      nowMs,
      otherParticipantsGoneSinceMs,
      departureStopMs,
      expected,
    ) => {
      const run = useCase.run as unknown as (input: {
        nowMs: number;
        hardStopAtMs: number | null;
        aloneStopMs: number;
        lastOtherParticipantSeenAtMs: number | null;
        stillInCall: boolean;
        otherParticipantsGoneSinceMs: number | null;
        departureStopMs: number | null;
      }) => Promise<RecordingStopDecision>;

      await expect(
        run({
          nowMs,
          hardStopAtMs: null,
          aloneStopMs,
          lastOtherParticipantSeenAtMs: 10000,
          stillInCall: true,
          otherParticipantsGoneSinceMs,
          departureStopMs,
        }),
      ).resolves.toEqual(expected);
    },
  );
});
