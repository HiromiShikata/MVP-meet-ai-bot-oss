import { TranscriptLine } from '../../entities/TranscriptLine';

export type RecordingConsentScope =
  'granted' | 'transcription-only' | 'not-granted';

export interface RecordingConsentGate {
  requestRecordingConsent: () => Promise<RecordingConsentScope>;
  noteCaption: (line: TranscriptLine) => void;
}
