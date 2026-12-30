import { RecordingStopDecision } from '../entities/RecordingStopDecision';

export class RecordingStopDecideUseCase {
  run = async (input: {
    nowMs: number;
    hardStopAtMs: number | null;
    aloneStopMs: number;
    lastOtherParticipantSeenAtMs: number | null;
    stillInCall: boolean;
    closingSpokenAtMs?: number | null;
    otherParticipantCount?: number | null;
    otherParticipantsGoneSinceMs?: number | null;
    departureStopMs?: number | null;
  }): Promise<RecordingStopDecision> => {
    if (input.hardStopAtMs !== null && input.nowMs >= input.hardStopAtMs) {
      return { action: 'stop', reason: 'hard-stop-reached' };
    }
    if (input.stillInCall === false) {
      return { action: 'stop', reason: 'meeting-ended' };
    }
    if (
      input.departureStopMs !== undefined &&
      input.departureStopMs !== null &&
      input.otherParticipantsGoneSinceMs !== undefined &&
      input.otherParticipantsGoneSinceMs !== null &&
      input.nowMs >= input.otherParticipantsGoneSinceMs + input.departureStopMs
    ) {
      return { action: 'stop', reason: 'others-left' };
    }
    if (
      input.closingSpokenAtMs !== undefined &&
      input.closingSpokenAtMs !== null &&
      (input.otherParticipantCount === 0 ||
        (input.otherParticipantCount === null &&
          input.lastOtherParticipantSeenAtMs !== null &&
          input.lastOtherParticipantSeenAtMs >= input.closingSpokenAtMs)) &&
      input.nowMs >= input.closingSpokenAtMs + 10000
    ) {
      return { action: 'stop', reason: 'closing-finished-and-alone' };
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
