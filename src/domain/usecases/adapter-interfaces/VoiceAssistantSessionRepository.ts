import { VoiceConsentReply } from '../../entities/VoiceConsentReply';

export type VoiceConsentReplyEvent = {
  reply: VoiceConsentReply;
  utterance: string;
  atMs: number;
};

export type VoiceUtterance = {
  utterance: string;
  reply: VoiceConsentReply;
};

export interface VoiceAssistantSessionRepository {
  open: (input: { instructions: string }) => Promise<void>;
  speak: (text: string) => Promise<void>;
  waitForConsentReply: (
    timeoutMs: number,
  ) => Promise<VoiceConsentReplyEvent | null>;
  listenForUtterances: (handler: (event: VoiceUtterance) => void) => void;
  listenForSpeechActivity: (handler: () => void) => void;
  billedSeconds: () => number;
  close: () => Promise<void>;
}
