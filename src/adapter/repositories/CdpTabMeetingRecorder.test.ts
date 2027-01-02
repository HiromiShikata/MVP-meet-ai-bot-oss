import { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { promises as fsPromises } from 'fs';
import { PassThrough } from 'stream';
import { CDPSession, Page } from 'playwright';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';
import {
  buildExternalAudioCaptureArguments,
  CdpTabMeetingRecorder,
} from './CdpTabMeetingRecorder';

class FakeChildProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  autoCloseOnStdinEnd = true;
  readonly kill = jest.fn<boolean, [NodeJS.Signals?]>((signal) => {
    if (this.exitCode !== null) return true;
    if (signal === 'SIGKILL') return true;
    this.exitCode = signal === 'SIGINT' ? 255 : 1;
    this.emit('close', this.exitCode);
    return true;
  });

  constructor() {
    super();
    this.stderr.write('Press [q] to stop, [?] for help\n');
    this.stderr.write('out_time_us=100000\nprogress=continue\n');
    this.stdin.on('data', (chunk: Buffer) => {
      if (chunk.toString() !== 'q') return;
      if (this.exitCode !== null) return;
      this.exitCode = 0;
      this.emit('close', 0);
    });
    this.stdin.once('finish', () => {
      if (!this.autoCloseOnStdinEnd || this.exitCode !== null) return;
      this.exitCode = 0;
      this.emit('close', 0);
    });
  }

  emitSpawn = (): void => {
    queueMicrotask(() => this.emit('spawn'));
  };
}

class FakeCdpSession extends EventEmitter {
  readonly send = jest.fn(async (): Promise<void> => undefined);
}

class FakePage {
  constructor(private readonly cdpSession: FakeCdpSession) {}

  readonly context = jest.fn(() => ({
    newCDPSession: async (): Promise<CDPSession> =>
      this.cdpSession as unknown as CDPSession,
  }));
}

const transcript = (events: string[]): TranscriptRepository => ({
  writeLine: () => undefined,
  event: (message) => events.push(message),
});

const buildRecorder = (
  page: FakePage,
  processes: FakeChildProcess[],
  events: string[],
  stopTimeoutMs = 20,
): CdpTabMeetingRecorder => {
  const spawnProcess = jest.fn(() => {
    const process = processes.shift() ?? new FakeChildProcess();
    process.emitSpawn();
    return process as unknown as ChildProcess;
  });
  return new CdpTabMeetingRecorder(
    () => page as unknown as Page,
    transcript(events),
    spawnProcess,
    stopTimeoutMs,
  );
};

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('CdpTabMeetingRecorder video capture', () => {
  it('writes as many frames as elapsed time requires when timer ticks are lost', async () => {
    jest.useFakeTimers({ now: 0 });
    try {
      const video = new FakeChildProcess();
      let written = 0;
      const write = video.stdin.write.bind(video.stdin);
      video.stdin.write = ((chunk: Buffer) => {
        written += 1;
        return write(chunk);
      }) as typeof video.stdin.write;
      const cdp = new FakeCdpSession();
      const recorder = buildRecorder(new FakePage(cdp), [video], []);
      const started = recorder.start('/recording/meet-recording.mp4');
      await jest.advanceTimersByTimeAsync(0);
      await started;
      cdp.emit('Page.screencastFrame', {
        data: Buffer.from('frame').toString('base64'),
        sessionId: 1,
      });
      await jest.advanceTimersByTimeAsync(200);
      jest.setSystemTime(10000);
      await jest.advanceTimersByTimeAsync(200);
      expect(written).toBeGreaterThanOrEqual(50);
      expect(written).toBeLessThanOrEqual(52);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('CdpTabMeetingRecorder capture origins', () => {
  it.each([
    [-600, ['-itsoffset', '0.6']],
    [600, ['-itsoffset', '0.6']],
  ])(
    'muxes the audio against the first video frame for %d ms capture skew',
    async (audioOffsetMs, expectedAudioInputOption) => {
      jest.useFakeTimers({ now: 10000 });
      jest.spyOn(fsPromises, 'unlink').mockResolvedValue(undefined);
      const video = new FakeChildProcess();
      const audio = new FakeChildProcess();
      audio.stderr.read();
      const mux = new FakeChildProcess();
      const processes = [video, audio, mux];
      const muxArguments: string[][] = [];
      const cdp = new FakeCdpSession();
      const spawnProcess = jest.fn((_command: string, args: string[]) => {
        const process = processes.shift() ?? new FakeChildProcess();
        if (process === mux) {
          muxArguments.push(args);
          queueMicrotask(() => mux.emit('close', 0));
        } else {
          if (process === video) jest.setSystemTime(10000 + audioOffsetMs);
          process.emitSpawn();
        }
        return process as unknown as ChildProcess;
      });
      const recorder = new CdpTabMeetingRecorder(
        () => new FakePage(cdp) as unknown as Page,
        transcript([]),
        spawnProcess,
        20,
      );
      const started = recorder.start('/recording/meet-recording.mp4');
      await jest.advanceTimersByTimeAsync(0);
      await started;
      jest.setSystemTime(10000);
      cdp.emit('Page.screencastFrame', {
        data: Buffer.from('frame').toString('base64'),
        sessionId: 1,
      });
      audio.stderr.write('out_time_us=100000\n');
      await jest.advanceTimersByTimeAsync(0);
      expect(recorder.recordingOriginAtMs()).toBe(
        Math.min(10000, 10000 + audioOffsetMs),
      );
      const stopped = recorder.stop();
      await jest.advanceTimersByTimeAsync(0);
      await stopped;
      expect(muxArguments).toHaveLength(1);
      if (audioOffsetMs < 0) {
        expect(muxArguments[0].slice(0, 7)).toEqual([
          '-y',
          '-itsoffset',
          '0.6',
          '-i',
          '/recording/meet-recording.mp4.video.mkv',
          '-i',
          '/recording/meet-recording.mp4.audio.webm',
        ]);
        expect(muxArguments[0]).not.toContain('-ss');
      } else {
        expect(muxArguments[0]).toEqual(
          expect.arrayContaining(expectedAudioInputOption),
        );
      }
      expect(recorder.recordingOriginAtMs()).toBe(
        Math.min(10000, 10000 + audioOffsetMs),
      );
    },
  );
});

describe('CdpTabMeetingRecorder external audio capture arguments', () => {
  it('places each captured input on the origin clock before mixing', () => {
    expect(
      buildExternalAudioCaptureArguments({
        audioInputPath: '/recording/meet-recording.mp4.audio.webm',
        originAtMs: 1767000000123,
      }),
    ).toEqual([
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
      '[0:a]asetpts=PTS-1767000000.123/TB,aresample=48000:async=48000:min_hard_comp=0.1:first_pts=0[bot];[1:a]asetpts=PTS-1767000000.123/TB,aresample=48000:async=48000:min_hard_comp=0.1:first_pts=0[meeting];[bot][meeting]amix=inputs=2:duration=longest:dropout_transition=0,volume=2',
      '-progress',
      'pipe:2',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      '/recording/meet-recording.mp4.audio.webm',
    ]);
  });
});

describe('CdpTabMeetingRecorder process failures', () => {
  it('keeps intermediates and reports the video step when video ffmpeg exits early', async () => {
    const video = new FakeChildProcess();
    const events: string[] = [];
    const recorder = buildRecorder(
      new FakePage(new FakeCdpSession()),
      [video],
      events,
    );
    await recorder.start('/recording/meet-recording.mp4');
    video.stderr.write('video diagnostic\n');
    video.exitCode = 23;
    video.emit('close', 23);
    await expect(recorder.stop()).rejects.toThrow('video ffmpeg exited 23');
    expect(events.some((event) => event.includes('intermediates kept'))).toBe(
      true,
    );
  });

  it('kills a video process that does not exit before the stop timeout', async () => {
    const video = new FakeChildProcess();
    const events: string[] = [];
    const recorder = buildRecorder(
      new FakePage(new FakeCdpSession()),
      [video],
      events,
      5,
    );
    await recorder.start('/recording/meet-recording.mp4');
    video.autoCloseOnStdinEnd = false;
    await expect(recorder.stop()).rejects.toThrow('video ffmpeg timed out');
    expect(video.kill).toHaveBeenCalledWith('SIGKILL');
    expect(events.some((event) => event.includes('timed out'))).toBe(true);
  });

  it('does not capture meeting audio through the Meet tab', async () => {
    const cdp = new FakeCdpSession();
    const page = new FakePage(cdp);
    const recorder = buildRecorder(page, [], []);
    await recorder.start('/recording/meet-recording.mp4');
    await recorder.stop().catch(() => undefined);
    expect(cdp.listenerCount('Page.screencastFrame')).toBe(1);
  });

  it('deletes the output and intermediates when discard is requested', async () => {
    const video = new FakeChildProcess();
    const events: string[] = [];
    const recorder = buildRecorder(
      new FakePage(new FakeCdpSession()),
      [video],
      events,
    );
    await recorder.start('/recording/meet-recording.mp4');
    await recorder.discard();
    expect(events).toContain(
      'Recording deleted: /recording/meet-recording.mp4',
    );
  });

  it('reports a mux that fails to start', async () => {
    const video = new FakeChildProcess();
    const audio = new FakeChildProcess();
    const mux = new FakeChildProcess();
    const processes = [video, audio, mux];
    const recorder = new CdpTabMeetingRecorder(
      () => new FakePage(new FakeCdpSession()) as unknown as Page,
      transcript([]),
      () => {
        const process = processes.shift() ?? new FakeChildProcess();
        if (process === mux)
          queueMicrotask(() => mux.emit('error', new Error('spawn ENOENT')));
        else process.emitSpawn();
        return process as unknown as ChildProcess;
      },
      20,
    );
    await recorder.start('/recording/meet-recording.mp4');
    await expect(recorder.stop()).rejects.toThrow('spawn ENOENT');
  });

  it('leaves no audio process behind when video ffmpeg fails and audio does not stop', async () => {
    const video = new FakeChildProcess();
    const audio = new FakeChildProcess();
    audio.stdin.removeAllListeners('data');
    audio.autoCloseOnStdinEnd = false;
    const recorder = buildRecorder(
      new FakePage(new FakeCdpSession()),
      [video, audio],
      [],
      20,
    );
    await recorder.start('/recording/meet-recording.mp4');
    video.exitCode = 23;
    video.emit('close', 23);
    await expect(recorder.stop()).rejects.toThrow('video ffmpeg exited 23');
    expect(audio.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('reports a video process killed by a signal without waiting for the stop timeout', async () => {
    const video = new FakeChildProcess();
    const recorder = buildRecorder(
      new FakePage(new FakeCdpSession()),
      [video],
      [],
      60000,
    );
    await recorder.start('/recording/meet-recording.mp4');
    video.autoCloseOnStdinEnd = false;
    video.signalCode = 'SIGKILL';
    video.emit('close', null);
    await expect(recorder.stop()).rejects.toThrow('video ffmpeg exited 1');
    expect(video.kill).not.toHaveBeenCalled();
  });

  it('reports an audio process that exits successfully before stop', async () => {
    const audio = new FakeChildProcess();
    const events: string[] = [];
    const recorder = buildRecorder(
      new FakePage(new FakeCdpSession()),
      [new FakeChildProcess(), audio],
      events,
    );
    await recorder.start('/recording/meet-recording.mp4');
    audio.exitCode = 0;
    audio.emit('close', 0);
    expect(events).toContainEqual(
      expect.stringContaining('Audio ffmpeg exited before stop'),
    );
    await recorder.discard();
  });

  it('survives a broken pipe to the audio process', async () => {
    const audio = new FakeChildProcess();
    const recorder = buildRecorder(
      new FakePage(new FakeCdpSession()),
      [new FakeChildProcess(), audio],
      [],
    );
    await recorder.start('/recording/meet-recording.mp4');
    expect(() => audio.stdin.emit('error', new Error('EPIPE'))).not.toThrow();
    await recorder.discard();
  });

  it('stops both processes and deletes the files when the screencast fails to start', async () => {
    const video = new FakeChildProcess();
    const audio = new FakeChildProcess();
    const events: string[] = [];
    const removed = jest.spyOn(fsPromises, 'rm').mockResolvedValue(undefined);
    const cdp = new FakeCdpSession();
    cdp.send.mockRejectedValueOnce(new Error('screencast refused'));
    const spawned: string[][] = [];
    const processes = [video, audio];
    const recorder = new CdpTabMeetingRecorder(
      () => new FakePage(cdp) as unknown as Page,
      transcript(events),
      (_command, args) => {
        spawned.push(args);
        const process = processes.shift() ?? new FakeChildProcess();
        process.emitSpawn();
        return process as unknown as ChildProcess;
      },
      20,
    );

    await expect(
      recorder.start('/recording/meet-recording.mp4'),
    ).rejects.toThrow('screencast refused');

    expect(video.exitCode).not.toBeNull();
    expect(audio.exitCode).not.toBeNull();
    expect(spawned).toHaveLength(2);
    expect(removed).toHaveBeenCalledWith(
      '/recording/meet-recording.mp4.audio.webm',
      { force: true },
    );
    await recorder.stop();
    expect(spawned).toHaveLength(2);
    removed.mockRestore();
  });
});
