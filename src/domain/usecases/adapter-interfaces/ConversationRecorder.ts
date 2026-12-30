import { TranscriptLine } from '../../entities/TranscriptLine';
import { VoiceSpeech } from '../../entities/VoiceSpeech';

export interface ConversationRecorder {
  noteCaption: (line: TranscriptLine) => void;
  noteSpeech: (speech: VoiceSpeech) => void;
  noteRecordingStarted: (atMs: number) => void;
  grantConsent: () => Promise<void>;
  discard: () => Promise<void>;
  flush: () => Promise<void>;
  clearCaption?: () => Promise<void>;
}
