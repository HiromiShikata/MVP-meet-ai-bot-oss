import { VoiceConsentReply } from './VoiceConsentReply';

export type VoiceConsentAnswer = {
  recording: VoiceConsentReply;
  transcription: VoiceConsentReply;
};
