import { VoiceSpeech } from '../../entities/VoiceSpeech';
import { VoiceConsentReply } from '../../entities/VoiceConsentReply';
import { FacilitatorVoiceSetting } from '../../entities/FacilitatorVoice';

export type VoiceConsentReplyEvent = {
  reply: VoiceConsentReply;
  utterance: string;
  atMs: number;
};

export type VoiceUtterance = {
  utterance: string;
  reply: VoiceConsentReply;
};

export type VoiceSpeechDelivery = 'always' | 'unless-participant-answers';

export interface VoiceAssistantSessionRepository {
  open: (input: {
    instructions: string;
    voice?: FacilitatorVoiceSetting;
  }) => Promise<void>;
  startReAsk(): void;
  participantSpokeSinceReAskStarted(): boolean;
  speak: (text: string, delivery?: VoiceSpeechDelivery) => Promise<void>;
  waitForConsentReply: (
    timeoutMs: number,
  ) => Promise<VoiceConsentReplyEvent | null>;
  listenForUtterances: (handler: (event: VoiceUtterance) => void) => void;
  listenForSpeechActivity: (handler: () => void) => void;
  listenForSpeech?: (handler: (speech: VoiceSpeech) => void) => void;
  billedSeconds: () => number;
  isClosed: () => boolean;
  close: () => Promise<void>;
}
