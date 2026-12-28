import { VoiceConsentEvent } from '../entities/VoiceConsentEvent';
import { VoiceConsentState } from '../entities/VoiceConsentState';

export const VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS = 30000;

export class VoiceConsentDecideUseCase {
  startAsking = (atMs: number): VoiceConsentState => ({
    phase: 'asking',
    askedAtMs: atMs,
    askCount: 1,
  });

  run = (input: {
    state: VoiceConsentState;
    event: VoiceConsentEvent;
  }): VoiceConsentState => {
    const { state, event } = input;
    if (state.phase !== 'asking') return state;
    if (event.kind === 'reply') {
      if (event.reply === 'ok') {
        return {
          phase: 'granted',
          decidedAtMs: event.atMs,
          utterance: event.utterance,
        };
      }
      if (event.reply === 'refused') {
        return {
          phase: 'refused',
          decidedAtMs: event.atMs,
          utterance: event.utterance,
        };
      }
      if (state.askCount === 1) {
        return { phase: 'asking', askedAtMs: event.atMs, askCount: 2 };
      }
      return {
        phase: 'not-recorded',
        decidedAtMs: event.atMs,
        reason: 'unclear',
        utterance: event.utterance,
      };
    }
    if (event.nowMs - state.askedAtMs < VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS) {
      return state;
    }
    if (state.askCount === 1) {
      return { phase: 'asking', askedAtMs: event.nowMs, askCount: 2 };
    }
    return {
      phase: 'not-recorded',
      decidedAtMs: event.nowMs,
      reason: 'no-answer',
      utterance: null,
    };
  };
}
