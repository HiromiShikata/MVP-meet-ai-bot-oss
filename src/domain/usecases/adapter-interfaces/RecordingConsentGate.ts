import { TranscriptLine } from '../../entities/TranscriptLine';

export type RecordingConsentScope =
  'granted' | 'transcription-only' | 'not-granted';

export type CaptionObservationOutcome = 'observing' | 'setup-failed';

export type RecordingConsentCaptionWait = {
  observed: Promise<CaptionObservationOutcome>;
  event: (message: string) => void;
};

export interface RecordingConsentGate {
  requestRecordingConsent: (
    captionWait?: RecordingConsentCaptionWait,
  ) => Promise<RecordingConsentScope>;
  noteCaption: (line: TranscriptLine) => void;
  noteRecordingStarted?: (atMs: number) => void;
  prepareRecorder?: () => Promise<void>;
}
