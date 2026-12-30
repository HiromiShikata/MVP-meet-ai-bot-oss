import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';
import {
  buildFfmpegCaptureArguments,
  buildMp4FinalizeArguments,
  captureFilePathFor,
  FfmpegMeetingRecorder,
} from './FfmpegMeetingRecorder';
import {
  RecordingCaptureHandle,
  RecordingProcessHost,
} from './RecordingProcessHost';

class FakeRecordingProcessHost implements RecordingProcessHost {
  calls: string[] = [];
  captureArguments: string[][] = [];
  runCommands: { command: string; commandArguments: string[] }[] = [];
  removedFiles: string[] = [];
  exitsAfterRequestStop = true;
  exitsAfterKill = true;
  fileSize: number | null = 1000;
  runExitCode = 0;
  fileSizes: (number | null)[] = [];
  fileSizeReads = 0;
  exitSequence: boolean[] = [];
  failSinkStop = false;
  failSinkCreate = false;
  failDisplayStop = false;
  failCaptureStart = false;
  private exitWaits = 0;

  startVirtualDisplay = async (): Promise<{
    displayName: string;
    stop: () => Promise<void>;
  }> => {
    this.calls.push('startVirtualDisplay');
    return {
      displayName: ':99',
      stop: async () => {
        this.calls.push('stopDisplay');
        if (this.failDisplayStop) {
          throw new Error('display stop failed');
        }
      },
    };
  };

  createMonitoredAudioSink = async (
    sinkName: string,
  ): Promise<{ stop: () => Promise<void> }> => {
    this.calls.push(`createSink:${sinkName}`);
    if (this.failSinkCreate) {
      throw new Error('sink create failed');
    }
    return {
      stop: async () => {
        this.calls.push('stopSink');
        if (this.failSinkStop) {
          throw new Error('sink stop failed');
        }
      },
    };
  };

  startCapture = (ffmpegArguments: string[]): RecordingCaptureHandle => {
    if (this.failCaptureStart) throw new Error('ffmpeg could not be started');
    this.calls.push('startCapture');
    this.captureArguments.push(ffmpegArguments);
    this.exitWaits = 0;
    return {
      requestStop: () => {
        this.calls.push('requestStop');
      },
      waitForExit: async (timeoutMs: number) => {
        this.calls.push(`waitForExit:${timeoutMs}`);
        this.exitWaits += 1;
        if (this.exitSequence.length > 0)
          return this.exitSequence.shift() ?? false;
        if (this.exitWaits === 1) {
          return this.exitsAfterRequestStop;
        }
        return this.exitsAfterKill;
      },
      kill: () => {
        this.calls.push('kill');
      },
    };
  };

  runToCompletion = async (
    command: string,
    commandArguments: string[],
  ): Promise<number> => {
    this.calls.push(`run:${command}`);
    this.runCommands.push({ command, commandArguments });
    return this.runExitCode;
  };

  fileSizeBytes = (filePath: string): number | null => {
    this.calls.push(`fileSize:${filePath}`);
    this.fileSizeReads += 1;
    if (this.fileSizes.length > 0)
      return this.fileSizes[
        Math.min(this.fileSizeReads - 1, this.fileSizes.length - 1)
      ];
    return this.fileSize;
  };

  removeFile = (filePath: string): void => {
    this.calls.push(`remove:${filePath}`);
    this.removedFiles.push(filePath);
  };
}

const buildRecorder = (): {
  host: FakeRecordingProcessHost;
  events: string[];
  recorder: FfmpegMeetingRecorder;
} => {
  const host = new FakeRecordingProcessHost();
  const events: string[] = [];
  const transcript: TranscriptRepository = {
    writeLine: () => undefined,
    event: (message) => events.push(message),
  };
  return {
    host,
    events,
    recorder: new FfmpegMeetingRecorder(host, transcript, 'meet-record-1'),
  };
};

const mp4Path = '/out/meet-recording.mp4';
const mkvPath = '/out/meet-recording.mkv';

describe('captureFilePathFor', () => {
  it.each<[string, string]>([
    ['/out/meet-recording.mp4', '/out/meet-recording.mkv'],
    ['/a/b.mp4', '/a/b.mkv'],
    ['/a/b.mp4.mp4', '/a/b.mp4.mkv'],
    ['/a/b', '/a/b.mkv'],
    ['/a/b.mov', '/a/b.mov.mkv'],
  ])('%s -> %s', (input, expected) => {
    expect(captureFilePathFor(input)).toBe(expected);
  });
});

describe('buildFfmpegCaptureArguments', () => {
  it.each<[string, string, string, string]>([
    [':99', 'meet-record-1', '/out/a.mkv', ':99.0+0,0'],
    [':7', 'sink', '/tmp/b.mkv', ':7.0+0,0'],
  ])(
    'builds the capture command for display %s',
    (displayName, pulseSinkName, captureFilePath, grabInput) => {
      expect(
        buildFfmpegCaptureArguments({
          displayName,
          pulseSinkName,
          captureFilePath,
        }),
      ).toEqual([
        '-y',
        '-thread_queue_size',
        '512',
        '-f',
        'x11grab',
        '-draw_mouse',
        '0',
        '-copyts',
        '-avoid_negative_ts',
        'make_zero',
        '-framerate',
        '15',
        '-video_size',
        '1280x720',
        '-i',
        grabInput,
        '-thread_queue_size',
        '512',
        '-f',
        'pulse',
        '-i',
        `${pulseSinkName}.monitor`,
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
        captureFilePath,
      ]);
    },
  );
});

describe('buildMp4FinalizeArguments', () => {
  it.each<[string, string]>([
    ['/out/a.mkv', '/out/a.mp4'],
    ['/x/y.mkv', '/x/y.mp4'],
  ])('remuxes %s into %s', (captureFilePath, mp4FilePath) => {
    expect(buildMp4FinalizeArguments(captureFilePath, mp4FilePath)).toEqual([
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
    ]);
  });
});

describe('FfmpegMeetingRecorder', () => {
  it('prepares the virtual display and the audio sink and returns the environment', async () => {
    const { host, recorder } = buildRecorder();
    const environment = await recorder.prepareEnvironment();
    expect(environment).toEqual({
      DISPLAY: ':99',
      PULSE_SINK: 'meet-record-1',
    });
    expect(host.calls).toEqual([
      'startVirtualDisplay',
      'createSink:meet-record-1',
    ]);
  });

  it('stops the virtual display and rethrows when the audio sink cannot be created', async () => {
    const { host, recorder } = buildRecorder();
    host.failSinkCreate = true;
    await expect(recorder.prepareEnvironment()).rejects.toThrow(
      'sink create failed',
    );
    expect(host.calls).toEqual([
      'startVirtualDisplay',
      'createSink:meet-record-1',
      'stopDisplay',
    ]);
  });

  it('prepares only once and returns the same result on a second call', async () => {
    const { host, recorder } = buildRecorder();
    const first = await recorder.prepareEnvironment();
    const second = await recorder.prepareEnvironment();
    expect(second).toEqual(first);
    expect(
      host.calls.filter((call) => call === 'startVirtualDisplay'),
    ).toHaveLength(1);
    expect(
      host.calls.filter((call) => call.startsWith('createSink')),
    ).toHaveLength(1);
  });

  it('throws when start is called before the environment is prepared', async () => {
    const { host, recorder } = buildRecorder();
    await expect(recorder.start(mp4Path)).rejects.toThrow(
      'recording environment is not prepared',
    );
    expect(host.captureArguments).toHaveLength(0);
  });

  it('starts one capture to the mkv file with the contract arguments', async () => {
    const { host, recorder } = buildRecorder();
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    expect(host.captureArguments).toEqual([
      buildFfmpegCaptureArguments({
        displayName: ':99',
        pulseSinkName: 'meet-record-1',
        captureFilePath: mkvPath,
      }),
    ]);
  });

  it('rejects start when ffmpeg cannot be started', async () => {
    const { host, recorder } = buildRecorder();
    host.failCaptureStart = true;
    await recorder.prepareEnvironment();
    await expect(recorder.start(mp4Path)).rejects.toThrow(
      'ffmpeg could not be started',
    );
  });

  it('does nothing when started twice', async () => {
    const { host, recorder } = buildRecorder();
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    await recorder.start(mp4Path);
    expect(host.captureArguments).toHaveLength(1);
  });

  it('prepares capture resources without capturing until start is called', async () => {
    const { host, recorder } = buildRecorder();

    await recorder.prepare(mp4Path);

    expect(host.calls).toEqual([
      'startVirtualDisplay',
      'createSink:meet-record-1',
    ]);
    expect(host.captureArguments).toHaveLength(0);

    await recorder.start(mp4Path);

    expect(host.captureArguments).toHaveLength(1);
  });

  it('stops gracefully, remuxes to mp4 and removes the capture file', async () => {
    const { host, events, recorder } = buildRecorder();
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    host.calls.length = 0;
    await recorder.stop();
    expect(host.calls).toEqual([
      'requestStop',
      'waitForExit:30000',
      `fileSize:${mkvPath}`,
      'run:ffmpeg',
      `remove:${mkvPath}`,
      'stopSink',
      'stopDisplay',
    ]);
    expect(host.runCommands).toEqual([
      {
        command: 'ffmpeg',
        commandArguments: buildMp4FinalizeArguments(mkvPath, mp4Path),
      },
    ]);
    expect(events).toContain(`Recording saved: ${mp4Path}`);
  });

  it('discards all recording files and logs deletion without saving', async () => {
    const { host, events, recorder } = buildRecorder();
    await recorder.prepare(mp4Path);
    await recorder.start(mp4Path);

    await recorder.discard();

    expect(host.removedFiles).toEqual([mp4Path, mkvPath]);
    expect(events).toContain(`Recording deleted: ${mp4Path}`);
    expect(events.some((event) => event.startsWith('Recording saved'))).toBe(
      false,
    );
  });

  it('kills the capture when it does not exit after the stop request', async () => {
    const { host, recorder } = buildRecorder();
    host.exitsAfterRequestStop = false;
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    host.calls.length = 0;
    await recorder.stop();
    expect(host.calls.slice(0, 5)).toEqual([
      'requestStop',
      'waitForExit:30000',
      'kill',
      'waitForExit:30000',
      `fileSize:${mkvPath}`,
    ]);
    expect(host.runCommands).toHaveLength(1);
  });

  it('does not kill the capture when it exits after the stop request', async () => {
    const { host, recorder } = buildRecorder();
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    await recorder.stop();
    expect(host.calls).not.toContain('kill');
  });

  it('waits while the capture file keeps growing after the stop request', async () => {
    const { host, recorder } = buildRecorder();
    host.exitSequence = [false, false, true];
    host.fileSizes = [100, 200, 200];
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);

    await recorder.stop();

    expect(host.calls).not.toContain('kill');
    expect(host.fileSizeReads).toBeGreaterThanOrEqual(3);
  });

  it('keeps the capture file and reports the failure when the remux fails', async () => {
    const { host, events, recorder } = buildRecorder();
    host.runExitCode = 1;
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    await expect(recorder.stop()).rejects.toThrow(
      'Recording finalize failed with exit code 1',
    );
    expect(host.removedFiles).toEqual([]);
    expect(events.some((event) => event.startsWith('Recording saved'))).toBe(
      false,
    );
    expect(events.some((event) => /fail/i.test(event))).toBe(true);
  });

  it.each<[string, number | null]>([
    ['empty capture file', 0],
    ['missing capture file', null],
  ])('reports no data for an %s', async (_name, size) => {
    const { host, events, recorder } = buildRecorder();
    host.fileSize = size;
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    await expect(recorder.stop()).rejects.toThrow(
      'No recording data was produced.',
    );
    expect(events).toContain('No recording data was produced.');
    expect(host.runCommands).toEqual([]);
    expect(host.removedFiles).toEqual([]);
  });

  it('is idempotent when stop is called repeatedly', async () => {
    const { host, events, recorder } = buildRecorder();
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    await recorder.stop();
    const callsAfterFirstStop = [...host.calls];
    const eventsAfterFirstStop = [...events];
    await recorder.stop();
    expect(host.calls).toEqual(callsAfterFirstStop);
    expect(events).toEqual(eventsAfterFirstStop);
    expect(host.calls.filter((call) => call === 'stopSink')).toHaveLength(1);
    expect(host.calls.filter((call) => call === 'stopDisplay')).toHaveLength(1);
  });

  it('tears down the sink then the display when stopped without a start', async () => {
    const { host, recorder } = buildRecorder();
    await recorder.prepareEnvironment();
    host.calls.length = 0;
    await recorder.stop();
    expect(host.calls).toEqual(['stopSink', 'stopDisplay']);
  });

  it('does nothing when stopped without any preparation', async () => {
    const { host, recorder } = buildRecorder();
    await expect(recorder.stop()).resolves.toBeUndefined();
    expect(host.calls).toEqual([]);
  });

  it('logs and swallows a failing sink stop and still stops the display', async () => {
    const { host, events, recorder } = buildRecorder();
    host.failSinkStop = true;
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    await expect(recorder.stop()).resolves.toBeUndefined();
    expect(host.calls).toContain('stopDisplay');
    expect(events.some((event) => event.includes('sink stop failed'))).toBe(
      true,
    );
  });

  it('logs and swallows a failing display stop', async () => {
    const { host, events, recorder } = buildRecorder();
    host.failDisplayStop = true;
    await recorder.prepareEnvironment();
    await recorder.start(mp4Path);
    await expect(recorder.stop()).resolves.toBeUndefined();
    expect(events.some((event) => event.includes('display stop failed'))).toBe(
      true,
    );
  });
});
