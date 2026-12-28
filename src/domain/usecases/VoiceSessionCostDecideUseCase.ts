export const GPT_LIVE_CONVERSATION_USD_PER_MINUTE = 0.05;
export const VOICE_SESSION_CLOSE_MARGIN_SECONDS = 60;

export type VoiceSessionCostDecision =
  | { type: 'continue'; estimatedUsd: number }
  | { type: 'close'; estimatedUsd: number };

export class VoiceSessionCostDecideUseCase {
  run = (input: {
    billedSeconds: number;
    limitUsd: number;
  }): VoiceSessionCostDecision => {
    if (!Number.isFinite(input.billedSeconds) || input.billedSeconds < 0) {
      throw new Error('billedSeconds must be a finite non-negative number');
    }
    if (!Number.isFinite(input.limitUsd) || input.limitUsd <= 0) {
      throw new Error('limitUsd must be a finite number greater than zero');
    }
    const estimatedUsd =
      (input.billedSeconds / 60) * GPT_LIVE_CONVERSATION_USD_PER_MINUTE;
    const marginUsd =
      (VOICE_SESSION_CLOSE_MARGIN_SECONDS / 60) *
      GPT_LIVE_CONVERSATION_USD_PER_MINUTE;
    return {
      type: estimatedUsd + marginUsd >= input.limitUsd ? 'close' : 'continue',
      estimatedUsd,
    };
  };
}
