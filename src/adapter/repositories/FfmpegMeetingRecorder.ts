import { MeetingRecorder } from '../../domain/usecases/adapter-interfaces/MeetingRecorder';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';
import {
  RecordingCaptureHandle,
  RecordingProcessHost,
} from './RecordingProcessHost';

export const buildFfmpegCaptureArguments = (input: {
  displayName: string;
  pulseSinkName: string;
  captureFilePath: string;
}): string[] => [
  '-y',
  '-thread_queue_size',
  '512',
  '-f',
  'x11grab',
  '-draw_mouse',
  '0',
  '-copyts',
  '-framerate',
  '15',
  '-video_size',
  '1280x720',
  '-i',
  `${input.displayName}.0+0,0`,
  '-thread_queue_size',
  '512',
  '-f',
  'pulse',
  '-i',
  `${input.pulseSinkName}.monitor`,
  '-c:v',
  'libx264',
  '-preset',
  'ultrafast',
  '-crf',
  '28',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-b:a',
  '128k',
  '-avoid_negative_ts',
  'make_zero',
  input.captureFilePath,
];

export const buildMp4FinalizeArguments = (
  captureFilePath: string,
  mp4FilePath: string,
): string[] => [
  '-y',
  '-loglevel',
  'error',
  '-i',
  captureFilePath,
  '-c:v',
  'copy',
  '-movflags',
  '+faststart',
  mp4FilePath,
];

export const captureFilePathFor = (mp4FilePath: string): string =>
  mp4FilePath.endsWith('.mp4')
    ? `${mp4FilePath.slice(0, -'.mp4'.length)}.mkv`
    : `${mp4FilePath}.mkv`;

type PreparedEnvironment = {
  displayName: string;
  stopDisplay: () => Promise<void>;
  stopSink: () => Promise<void>;
};

type ActiveCapture = {
  handle: RecordingCaptureHandle;
  mp4FilePath: string;
  captureFilePath: string;
  initialCaptureFileSize: number | null;
  fileGrewBeforeStop: boolean;
};

export class FfmpegMeetingRecorder implements MeetingRecorder {
  private prepared: PreparedEnvironment | null = null;
  private preparing: Promise<PreparedEnvironment> | null = null;
  private capture: ActiveCapture | null = null;
  private captureFailure: Error | null = null;
  private outputFilePath: string | null = null;
  private discarding = false;

  constructor(
    readonly host: RecordingProcessHost,
    readonly transcriptRepository: TranscriptRepository,
    readonly sinkName: string,
  ) {}

  prepareEnvironment = async (): Promise<Record<string, string>> => {
    if (this.preparing === null) {
      this.preparing = this.prepareEnvironmentInternal();
    }
    const prepared = await this.preparing;
    return { DISPLAY: prepared.displayName, PULSE_SINK: this.sinkName };
  };

  prepare = async (outputFilePath: string): Promise<void> => {
    this.outputFilePath = outputFilePath;
    await this.prepareEnvironment();
  };

  start = async (outputFilePath: string): Promise<void> => {
    if (this.prepared === null) {
      throw new Error('recording environment is not prepared');
    }
    if (this.capture !== null) {
      return;
    }
    const captureFilePath = captureFilePathFor(outputFilePath);
    try {
      const initialCaptureFileSize = this.host.fileSizeBytes(captureFilePath);
      const nextCaptureFileSize = this.host.fileSizeBytes(captureFilePath);
      this.capture = {
        handle: this.host.startCapture(
          buildFfmpegCaptureArguments({
            displayName: this.prepared.displayName,
            pulseSinkName: this.sinkName,
            captureFilePath,
          }),
        ),
        mp4FilePath: outputFilePath,
        captureFilePath,
        initialCaptureFileSize,
        fileGrewBeforeStop:
          initialCaptureFileSize !== null &&
          nextCaptureFileSize !== null &&
          nextCaptureFileSize !== initialCaptureFileSize,
      };
    } catch (error) {
      this.captureFailure =
        error instanceof Error ? error : new Error(String(error));
      this.transcriptRepository.event(
        `Recording ffmpeg start failed: ${this.messageOf(error)}`,
      );
      throw error;
    }
  };

  stop = async (): Promise<void> => {
    const capture = this.capture;
    this.capture = null;
    let failure: Error | null = this.captureFailure;
    this.captureFailure = null;
    if (capture !== null) {
      try {
        await this.finalize(capture);
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      }
    }
    await this.tearDown();
    if (failure) throw failure;
  };

  private prepareEnvironmentInternal =
    async (): Promise<PreparedEnvironment> => {
      const display = await this.host.startVirtualDisplay();
      let sink: { stop: () => Promise<void> };
      try {
        sink = await this.host.createMonitoredAudioSink(this.sinkName);
      } catch (error) {
        await display
          .stop()
          .catch((stopError) =>
            this.transcriptRepository.event(
              `Failed to stop the virtual display after the audio sink failed: ${
                stopError instanceof Error
                  ? stopError.message
                  : String(stopError)
              }`,
            ),
          );
        throw error;
      }
      this.prepared = {
        displayName: display.displayName,
        stopDisplay: display.stop,
        stopSink: sink.stop,
      };
      return this.prepared;
    };

  private finalize = async (capture: ActiveCapture): Promise<void> => {
    capture.handle.requestStop();
    let exited = await capture.handle.waitForExit(30000);
    let previousSize = capture.initialCaptureFileSize;
    let stableWaits = 0;
    let observedGrowth = capture.fileGrewBeforeStop;
    if (!exited && !observedGrowth && previousSize !== null) {
      capture.handle.kill();
      await capture.handle.waitForExit(10000);
      exited = true;
    }
    while (!exited && stableWaits < 2) {
      if (!observedGrowth && previousSize !== null) break;
      const size = this.host.fileSizeBytes(capture.captureFilePath);
      if (size !== null && size !== previousSize) {
        previousSize = size;
        stableWaits = 0;
        observedGrowth = true;
      } else {
        stableWaits += 1;
      }
      if ((!observedGrowth && stableWaits >= 1) || stableWaits >= 2) break;
      exited = await capture.handle.waitForExit(30000);
    }
    if (!exited) {
      capture.handle.kill();
      await capture.handle.waitForExit(10000);
    }
    const size = this.host.fileSizeBytes(capture.captureFilePath);
    if (size === null || size <= 0) {
      this.transcriptRepository.event('No recording data was produced.');
      throw new Error('No recording data was produced.');
    }
    const exitCode = await this.host.runToCompletion(
      'ffmpeg',
      buildMp4FinalizeArguments(capture.captureFilePath, capture.mp4FilePath),
    );
    if (exitCode === 0) {
      if (!this.discarding) {
        this.host.removeFile(capture.captureFilePath);
        this.transcriptRepository.event(
          `Recording saved: ${capture.mp4FilePath}`,
        );
      }
      return;
    }
    this.transcriptRepository.event(
      `Recording finalize failed with exit code ${exitCode}; capture file kept: ${capture.captureFilePath}`,
    );
    throw new Error(`Recording finalize failed with exit code ${exitCode}`);
  };

  private tearDown = async (): Promise<void> => {
    const prepared = this.prepared;
    this.prepared = null;
    if (prepared === null) {
      return;
    }
    try {
      await prepared.stopSink();
    } catch (error) {
      this.transcriptRepository.event(
        `Audio sink stop failed: ${this.messageOf(error)}`,
      );
    }
    try {
      await prepared.stopDisplay();
    } catch (error) {
      this.transcriptRepository.event(
        `Virtual display stop failed: ${this.messageOf(error)}`,
      );
    }
  };

  private messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

  discard = async (): Promise<void> => {
    this.discarding = true;
    let failure: unknown = null;
    try {
      await this.stop();
    } catch (error) {
      failure = error;
    }
    try {
      if (this.outputFilePath !== null) {
        this.host.removeFile(this.outputFilePath);
        this.host.removeFile(captureFilePathFor(this.outputFilePath));
        this.transcriptRepository.event(
          `Recording deleted: ${this.outputFilePath}`,
        );
      }
    } finally {
      this.discarding = false;
      this.outputFilePath = null;
    }
    if (failure !== null) throw failure;
  };
}
