export interface VoiceSessionEventLog {
  append: (event: Record<string, unknown>) => void;
  allowTranscripts: () => void;
  discardTranscripts: () => Promise<void>;
}
