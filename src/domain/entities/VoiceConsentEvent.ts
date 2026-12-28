import { VoiceConsentReply } from './VoiceConsentReply';

export type VoiceConsentEvent =
  | { kind: 'reply'; reply: VoiceConsentReply; utterance: string; atMs: number }
  | { kind: 'time-passed'; nowMs: number };
