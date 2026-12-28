export interface MeetingRecorder {
  start: (outputFilePath: string) => Promise<void>;
  stop: () => Promise<void>;
}
