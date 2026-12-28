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
});
