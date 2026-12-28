export type RecordingCaptureHandle = {
  requestStop: () => void;
  waitForExit: (timeoutMs: number) => Promise<boolean>;
  kill: () => void;
};

export interface RecordingProcessHost {
  startVirtualDisplay: () => Promise<{
    displayName: string;
    stop: () => Promise<void>;
  }>;
  createMonitoredAudioSink: (
    sinkName: string,
  ) => Promise<{ stop: () => Promise<void> }>;
  startCapture: (ffmpegArguments: string[]) => RecordingCaptureHandle;
  runToCompletion: (
    command: string,
    commandArguments: string[],
  ) => Promise<number>;
  fileSizeBytes: (filePath: string) => number | null;
  removeFile: (filePath: string) => void;
}
