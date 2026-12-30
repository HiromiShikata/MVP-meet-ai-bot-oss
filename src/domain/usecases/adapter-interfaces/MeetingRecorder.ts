export interface MeetingRecorder {
  prepare?: (outputFilePath: string) => Promise<void>;
  start: (outputFilePath: string) => Promise<void>;
  stop: () => Promise<void>;
  discard?: () => Promise<void>;
  recordingOriginAtMs?: () => number | null;
}
