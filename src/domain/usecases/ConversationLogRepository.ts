export type ConversationLogEntry = {
  speakerName: string;
  speakerRole: 'bot' | 'participant';
  atMs: number;
  recordingOffsetMs: number | null;
  text: string;
};

export interface ConversationLogRepository {
  append: (entry: ConversationLogEntry) => Promise<void>;
  discard: () => Promise<void>;
}
