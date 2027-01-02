import { VoiceSpeech } from '../../entities/VoiceSpeech';
import { VoiceConsentReply } from '../../entities/VoiceConsentReply';
import { VoiceConsentQuestion } from '../../entities/VoiceConsentRecord';
import { FacilitatorVoice } from '../../entities/FacilitatorVoice';

export type VoiceConsentReplyEvent = {
  reply: VoiceConsentReply;
  utterance: string;
  atMs: number;
};

export type VoiceUtterance = {
  utterance: string;
  reply: VoiceConsentReply;
};

export type FacilitationSpeechDelivery =
  'facilitation-line' | 'facilitation-closing';

export type VoiceSpeechDelivery =
  'always' | 'unless-participant-answers' | FacilitationSpeechDelivery;

export interface VoiceAssistantSessionRepository {
  open: (input: {
    instructions: string;
    voice?: FacilitatorVoice;
  }) => Promise<void>;
  startReAsk(): void;
  participantSpokeSinceReAskStarted(): boolean;
  hasConsentReplyContinuation?: () => boolean;
  speak: (text: string, delivery?: VoiceSpeechDelivery) => Promise<void>;
  beginExclusiveSpeech(): void;
  endExclusiveSpeech(): void;
  appendInstructions(text: string): void;
  waitForConsentReply: (
    timeoutMs: number,
    question?: VoiceConsentQuestion,
  ) => Promise<VoiceConsentReplyEvent | null>;
  listenForUtterances: (handler: (event: VoiceUtterance) => void) => void;
  listenForSpeechActivity: (handler: () => void) => void;
  listenForSpeech?: (handler: (speech: VoiceSpeech) => void) => void;
  billedSeconds: () => number;
  isClosed: () => boolean;
  close: () => Promise<void>;
}
