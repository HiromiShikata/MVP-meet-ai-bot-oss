import { promises as fsPromises } from 'fs';
import { spawn, ChildProcess } from 'child_process';
import { CDPSession, Page } from 'playwright';
import { MeetingRecorder } from '../../domain/usecases/adapter-interfaces/MeetingRecorder';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';

export const buildTabRecordingMuxArguments = (input: {
  videoInputPath: string;
  audioInputPath: string;
  outputFilePath: string;
  audioOffsetMs?: number;
}): string[] => [
  '-y',
  ...(input.audioOffsetMs !== undefined && input.audioOffsetMs < 0
    ? ['-itsoffset', String(-input.audioOffsetMs / 1000)]
    : []),
  '-i',
  input.videoInputPath,
  ...(input.audioOffsetMs !== undefined && input.audioOffsetMs > 0
    ? ['-itsoffset', String(input.audioOffsetMs / 1000)]
    : []),
  '-i',
  input.audioInputPath,
  '-c:v',
  'copy',
  '-c:a',
  'aac',
  '-movflags',
  '+faststart',
  input.outputFilePath,
];

export const buildExternalAudioCaptureArguments = (input: {
  audioInputPath: string;
  originAtMs: number;
}): string[] => {
  const originSeconds = (input.originAtMs / 1000).toFixed(3);
  const aligned = (source: string): string =>
    `[${source}]asetpts=PTS-${originSeconds}/TB,aresample=48000:async=48000:min_hard_comp=0.1:first_pts=0`;
  return [
    '-y',
    '-copyts',
    '-thread_queue_size',
    '1024',
    '-f',
    'pulse',
    '-i',
    'meet_mic.monitor',
    '-thread_queue_size',
    '1024',
    '-f',
    'pulse',
    '-i',
    'meet_speaker.monitor',
    '-filter_complex',
    `${aligned('0:a')}[bot];${aligned('1:a')}[meeting];[bot][meeting]amix=inputs=2:duration=longest:dropout_transition=0,volume=2`,
    '-progress',
    'pipe:2',
    '-c:a',
    'libopus',
    '-f',
    'webm',
    input.audioInputPath,
  ];
};

const readLastStderrLines = (stderr: string): string =>
  stderr
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .slice(-20)
    .join('\n');

const waitForProcess = async (
  process: ChildProcess,
  stderrTail: () => string,
  timeoutMs: number,
): Promise<{ exitCode: number; stderr: string; timedOut: boolean }> => {
  if (process.exitCode !== null || process.signalCode)
    return Promise.resolve({
      exitCode: process.exitCode ?? 1,
      stderr: stderrTail(),
      timedOut: false,
    });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: {
      exitCode: number;
      stderr: string;
      timedOut: boolean;
    }): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const timeout = setTimeout(() => {
      process.kill('SIGKILL');
      finish({ exitCode: 1, stderr: stderrTail(), timedOut: true });
    }, timeoutMs);
    process.once('error', (error) => {
      clearTimeout(timeout);
      finish({
        exitCode: 1,
        stderr: `${stderrTail()}\n${error.message}`,
        timedOut: false,
      });
    });
    process.once('close', (code) => {
      clearTimeout(timeout);
      finish({
        exitCode: code ?? 1,
        stderr: stderrTail(),
        timedOut: false,
      });
    });
  });
};

const attachStderrDrain = (process: ChildProcess): (() => string) => {
  const lines: string[] = [];
  process.stderr?.on('data', (chunk: Buffer) => {
    lines.push(...chunk.toString().split(/\r?\n/).filter(Boolean));
    if (lines.length > 20) lines.splice(0, lines.length - 20);
  });
  return () => lines.join('\n');
};

export class CdpTabMeetingRecorder implements MeetingRecorder {
  private page: Page | null = null;
  private videoProcess: ChildProcess | null = null;
  private audioProcess: ChildProcess | null = null;
  private outputFilePath: string | null = null;
  private screencastSession: CDPSession | null = null;
  private frame: Buffer | null = null;
  private frameTimer: ReturnType<typeof setInterval> | null = null;
  private videoStderrTail: (() => string) | null = null;
  private audioStderrTail: (() => string) | null = null;
  private videoFailure: Error | null = null;
  private audioFailure: Error | null = null;
  private videoStopping = false;
  private frameStartedAtMs: number | null = null;
  private firstVideoFrameAtMs: number | null = null;
  private firstAudioSampleAtMs: number | null = null;
  private writtenFrameCount = 0;
  private discarding = false;

  constructor(
    readonly pageGetter: () => Page | null,
    readonly transcriptRepository: TranscriptRepository,
    readonly spawnProcess: (command: string, args: string[]) => ChildProcess = (
      command,
      args,
    ) =>
      spawn(command, args, {
        stdio: ['pipe', 'ignore', 'pipe'],
      }),
    readonly stopTimeoutMs = 60000,
    readonly rejectsWithoutRemoteAudio = false,
  ) {}

  start = async (outputFilePath: string): Promise<void> => {
    if (this.videoProcess) return;
    this.page = this.pageGetter();
    if (!this.page)
      throw new Error('Cannot record before the Meet page exists');
    this.outputFilePath = outputFilePath;
    this.firstVideoFrameAtMs = null;
    this.firstAudioSampleAtMs = null;
    const videoPath = `${outputFilePath}.video.mkv`;
    const audioPath = `${outputFilePath}.audio.webm`;
    let videoProcess: ChildProcess;
    try {
      videoProcess = this.spawnProcess('ffmpeg', [
        '-y',
        '-f',
        'image2pipe',
        '-framerate',
        '5',
        '-c:v',
        'mjpeg',
        '-i',
        'pipe:0',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-vf',
        'scale=1280:720',
        videoPath,
      ]);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.videoFailure = failure;
      this.transcriptRepository.event(
        `CDP recording failed; start failed; intermediates kept: ${videoPath}, ${audioPath}; ${failure.message}`,
      );
      throw failure;
    }
    this.videoStderrTail = attachStderrDrain(videoProcess);
    videoProcess.stdin?.on('error', () => undefined);
    videoProcess.on('error', () => undefined);
    videoProcess.once('close', (code) => {
      if (this.videoStopping || this.videoFailure !== null) return;
      const stderr = readLastStderrLines(this.videoStderrTail?.() ?? '');
      this.videoFailure = new Error(
        `video ffmpeg exited ${code ?? 1}: ${stderr}`,
      );
      this.transcriptRepository.event(
        `Video ffmpeg exited with code ${code ?? 1}; stderr tail: ${stderr}`,
      );
    });
    this.videoProcess = videoProcess;
    await new Promise<void>((resolve, reject) => {
      const onSpawn = (): void => {
        videoProcess.removeListener('error', onError);
        resolve();
      };
      const onError = (error: Error): void => {
        videoProcess.removeListener('spawn', onSpawn);
        this.videoFailure = error;
        reject(error);
      };
      videoProcess.once('spawn', onSpawn);
      videoProcess.once('error', onError);
    });
    try {
      await this.startCapture(videoProcess, this.page, audioPath);
    } catch (error) {
      await this.discard().catch(() => undefined);
      throw error;
    }
  };

  private startCapture = async (
    videoProcess: ChildProcess,
    page: Page,
    audioPath: string,
  ): Promise<void> => {
    let audioProcess: ChildProcess;
    const audioOriginAtMs = Date.now();
    try {
      audioProcess = this.spawnProcess(
        'ffmpeg',
        buildExternalAudioCaptureArguments({
          audioInputPath: audioPath,
          originAtMs: audioOriginAtMs,
        }),
      );
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.videoFailure = failure;
      this.transcriptRepository.event(
        `CDP recording failed; audio capture start failed; ${failure.message}`,
      );
      throw failure;
    }
    this.audioProcess = audioProcess;
    this.audioStderrTail = attachStderrDrain(audioProcess);
    audioProcess.stderr?.on('data', (chunk: Buffer) => {
      if (this.firstAudioSampleAtMs !== null) return;
      const progress = chunk.toString().match(/out_time_us=(\d+)/);
      if (progress) this.firstAudioSampleAtMs = audioOriginAtMs;
    });
    audioProcess.stdin?.on('error', () => undefined);
    audioProcess.on('error', () => undefined);
    audioProcess.once('close', (code) => {
      if (code === 0) {
        if (!this.videoStopping)
          this.transcriptRepository.event('Audio ffmpeg exited before stop');
        return;
      }
      const stderr = readLastStderrLines(this.audioStderrTail?.() ?? '');
      this.audioFailure = new Error(
        `audio ffmpeg exited ${code ?? 1}: ${stderr}`,
      );
      this.transcriptRepository.event(
        `Audio ffmpeg exited with code ${code ?? 1}; stderr tail: ${stderr}`,
      );
    });
    const cdp = await page.context().newCDPSession(page);
    this.screencastSession = cdp;
    cdp.on('Page.screencastFrame', async (event) => {
      this.frame = Buffer.from(event.data, 'base64');
      if (this.frameStartedAtMs === null) this.frameStartedAtMs = Date.now();
      if (this.firstVideoFrameAtMs === null)
        this.firstVideoFrameAtMs = this.frameStartedAtMs;
      await cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId });
    });
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      maxWidth: 1280,
      maxHeight: 720,
    });
    this.frameTimer = setInterval(() => {
      if (!this.frame || !videoProcess.stdin?.writable) return;
      const startedAtMs = this.frameStartedAtMs ?? Date.now();
      this.frameStartedAtMs = startedAtMs;
      const requiredFrameCount = Math.floor((Date.now() - startedAtMs) / 200);
      while (this.writtenFrameCount < requiredFrameCount) {
        videoProcess.stdin.write(this.frame);
        this.writtenFrameCount += 1;
      }
    }, 200);
  };

  stop = async (): Promise<void> => {
    if (!this.outputFilePath || !this.videoProcess) return;
    const output = this.outputFilePath;
    const videoPath = `${output}.video.mkv`;
    const audioPath = `${output}.audio.webm`;
    let failure: Error | null = null;
    this.videoStopping = true;
    try {
      if (this.screencastSession) {
        try {
          await this.screencastSession.send('Page.stopScreencast');
        } catch (error) {
          this.transcriptRepository.event(
            `CDP screencast stop failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (
        this.frame !== null &&
        this.frameStartedAtMs !== null &&
        this.videoProcess.stdin?.writable
      ) {
        const requiredFrameCount = Math.floor(
          (Date.now() - this.frameStartedAtMs) / 200,
        );
        while (this.writtenFrameCount < requiredFrameCount) {
          this.videoProcess.stdin.write(this.frame);
          this.writtenFrameCount += 1;
        }
      }
      if (this.frameTimer) clearInterval(this.frameTimer);
      this.frameTimer = null;
      this.frameStartedAtMs = null;
      this.writtenFrameCount = 0;
      this.videoProcess.stdin?.end();
      if (this.audioProcess?.stdin?.writable) {
        this.audioProcess.stdin.write('q');
        this.audioProcess.stdin.end();
      }
      const [videoResult, audioResult] = await Promise.all([
        waitForProcess(
          this.videoProcess,
          this.videoStderrTail ?? (() => ''),
          this.stopTimeoutMs,
        ),
        this.audioProcess
          ? waitForProcess(
              this.audioProcess,
              this.audioStderrTail ?? (() => ''),
              this.stopTimeoutMs,
            )
          : { exitCode: 0, stderr: '', timedOut: false },
      ]);
      if (this.videoFailure) throw this.videoFailure;
      if (videoResult.timedOut)
        throw new Error(
          `video ffmpeg timed out: ${readLastStderrLines(videoResult.stderr)}`,
        );
      if (videoResult.exitCode !== 0)
        throw new Error(
          `video ffmpeg exited ${videoResult.exitCode}: ${readLastStderrLines(videoResult.stderr)}`,
        );
      if (this.audioFailure) throw this.audioFailure;
      if (audioResult.timedOut)
        throw new Error(
          `audio ffmpeg timed out: ${readLastStderrLines(audioResult.stderr)}`,
        );
      if (audioResult.exitCode !== 0)
        throw new Error(
          `audio ffmpeg exited ${audioResult.exitCode}: ${readLastStderrLines(audioResult.stderr)}`,
        );
      if (this.discarding) return;
      const mux = this.spawnProcess(
        'ffmpeg',
        buildTabRecordingMuxArguments({
          videoInputPath: videoPath,
          audioInputPath: audioPath,
          outputFilePath: output,
          audioOffsetMs:
            this.firstVideoFrameAtMs !== null &&
            this.firstAudioSampleAtMs !== null
              ? this.firstAudioSampleAtMs - this.firstVideoFrameAtMs
              : undefined,
        }),
      );
      const muxStderrTail = attachStderrDrain(mux);
      const muxResult = await waitForProcess(
        mux,
        muxStderrTail,
        this.stopTimeoutMs,
      );
      if (muxResult.timedOut)
        throw new Error(
          `mux ffmpeg timed out: ${readLastStderrLines(muxResult.stderr)}`,
        );
      if (muxResult.exitCode !== 0)
        throw new Error(
          `mux ffmpeg exited ${muxResult.exitCode}: ${readLastStderrLines(muxResult.stderr)}`,
        );
      await fsPromises.unlink(videoPath);
      await fsPromises.unlink(audioPath);
      this.transcriptRepository.event(`Recording saved: ${output}`);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    } finally {
      if (this.discarding) {
        await fsPromises.rm(output, { force: true });
        await fsPromises.rm(videoPath, { force: true });
        await fsPromises.rm(audioPath, { force: true });
        this.transcriptRepository.event(`Recording deleted: ${output}`);
      }
      if (this.frameTimer) clearInterval(this.frameTimer);
      this.frameTimer = null;
      this.videoProcess = null;
      this.videoStderrTail = null;
      this.audioProcess = null;
      this.audioStderrTail = null;
      this.outputFilePath = null;
      this.page = null;
      if (failure)
        this.transcriptRepository.event(
          `CDP recording failed; audio capture or video encoding step failed; intermediates kept: ${videoPath}, ${audioPath}; ${failure.message}`,
        );
      this.videoStopping = false;
      this.videoFailure = null;
      this.audioFailure = null;
    }
    if (failure) throw failure;
  };

  recordingOriginAtMs = (): number | null =>
    this.firstVideoFrameAtMs !== null && this.firstAudioSampleAtMs !== null
      ? Math.min(this.firstVideoFrameAtMs, this.firstAudioSampleAtMs)
      : this.firstVideoFrameAtMs;

  discard = async (): Promise<void> => {
    this.discarding = true;
    try {
      await this.stop();
    } finally {
      this.discarding = false;
    }
  };
}
