import { VoiceAnswerParticipant } from './VoiceAnswerParticipant';
import { VoiceConsentState } from './VoiceConsentState';

export type VoiceConsentQuestion =
  'recording-and-transcription' | 'transcription';

export type VoiceConsentRecord = {
  question: VoiceConsentQuestion;
  state: VoiceConsentState;
  recordedAtMs: number;
  participant: VoiceAnswerParticipant | null;
  speakerName: string | null;
};
