import { RecordingStopDecision } from '../entities/RecordingStopDecision';

export class RecordingStopDecideUseCase {
  run = async (input: {
    nowMs: number;
    hardStopAtMs: number | null;
    aloneStopMs: number;
    lastOtherParticipantSeenAtMs: number | null;
    stillInCall: boolean;
  }): Promise<RecordingStopDecision> => {
    if (input.hardStopAtMs !== null && input.nowMs >= input.hardStopAtMs) {
      return { action: 'stop', reason: 'hard-stop-reached' };
    }
    if (input.stillInCall === false) {
      return { action: 'stop', reason: 'meeting-ended' };
    }
    if (
      input.lastOtherParticipantSeenAtMs !== null &&
      input.nowMs - input.lastOtherParticipantSeenAtMs >= input.aloneStopMs
    ) {
      return { action: 'stop', reason: 'others-left' };
    }
    return { action: 'continue', reason: null };
  };
}
