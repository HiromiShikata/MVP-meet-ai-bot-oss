export type VoiceConsentState =
  | { phase: 'asking'; askedAtMs: number; askCount: 1 | 2 }
  | { phase: 'granted'; decidedAtMs: number; utterance: string }
  | { phase: 'refused'; decidedAtMs: number; utterance: string }
  | {
      phase: 'not-recorded';
      decidedAtMs: number;
      reason: 'no-answer' | 'unclear';
      utterance: string | null;
    };
