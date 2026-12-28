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
  'veryfast',
  '-crf',
  '28',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-b:a',
  '128k',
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
  '-c',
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
};

export class FfmpegMeetingRecorder implements MeetingRecorder {
  private prepared: PreparedEnvironment | null = null;
  private preparing: Promise<PreparedEnvironment> | null = null;
  private capture: ActiveCapture | null = null;

  constructor(
    readonly host: RecordingProcessHost,
    readonly transcriptRepository: TranscriptRepository,
    readonly sinkName: string,
  ) {}

  prepareEnvironment = async (): Promise<Record<string, string>> => {
    if (this.preparing === null) {
      this.preparing = this.prepare();
    }
    const prepared = await this.preparing;
    return { DISPLAY: prepared.displayName, PULSE_SINK: this.sinkName };
  };

  start = async (outputFilePath: string): Promise<void> => {
    if (this.prepared === null) {
      throw new Error('recording environment is not prepared');
    }
    if (this.capture !== null) {
      return;
    }
    const captureFilePath = captureFilePathFor(outputFilePath);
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
    };
  };

  stop = async (): Promise<void> => {
    const capture = this.capture;
    this.capture = null;
    if (capture !== null) {
      await this.finalize(capture);
    }
    await this.tearDown();
  };

  private prepare = async (): Promise<PreparedEnvironment> => {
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
              stopError instanceof Error ? stopError.message : String(stopError)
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
    const exited = await capture.handle.waitForExit(20000);
    if (!exited) {
      capture.handle.kill();
      await capture.handle.waitForExit(10000);
    }
    const size = this.host.fileSizeBytes(capture.captureFilePath);
    if (size === null || size <= 0) {
      this.transcriptRepository.event('No recording data was produced.');
      return;
    }
    const exitCode = await this.host.runToCompletion(
      'ffmpeg',
      buildMp4FinalizeArguments(capture.captureFilePath, capture.mp4FilePath),
    );
    if (exitCode === 0) {
      this.host.removeFile(capture.captureFilePath);
      this.transcriptRepository.event(
        `Recording saved: ${capture.mp4FilePath}`,
      );
      return;
    }
    this.transcriptRepository.event(
      `Recording finalize failed with exit code ${exitCode}; capture file kept: ${capture.captureFilePath}`,
    );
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
}
