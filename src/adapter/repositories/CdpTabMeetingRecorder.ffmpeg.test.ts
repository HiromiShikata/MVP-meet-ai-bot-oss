import { ChildProcess, spawn, spawnSync } from 'child_process';
import { EventEmitter } from 'events';
import {
  createReadStream,
  promises as fsPromises,
  createWriteStream,
} from 'fs';
import { mkdtemp, readFile } from 'fs/promises';
import { once } from 'events';
import { join } from 'path';
import { CDPSession, Page } from 'playwright';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';
import {
  buildExternalAudioCaptureArguments,
  buildTabRecordingMuxArguments,
  CdpTabMeetingRecorder,
} from './CdpTabMeetingRecorder';

jest.setTimeout(120000);

const trackedDirectories = new Set<string>();
const trackedProcesses = new Set<ChildProcess>();

const createTrackedDirectory = async (prefix: string): Promise<string> => {
  const directory = await mkdtemp(join(process.cwd(), prefix));
  trackedDirectories.add(directory);
  return directory;
};

afterEach(async () => {
  for (const process of trackedProcesses) {
    if (process.exitCode === null && process.signalCode === null)
      process.kill('SIGKILL');
  }
  trackedProcesses.clear();
  await Promise.all(
    [...trackedDirectories].map((directory) =>
      fsPromises.rm(directory, { recursive: true, force: true }),
    ),
  );
  trackedDirectories.clear();
});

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

const runCommand = (command: string, args: string[]) =>
  spawnSync(command, args, { encoding: 'utf8', timeout: 30000 });

const readVolume = (stderr: string): number => {
  const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?) dB/);
  expect(match).not.toBeNull();
  return Number(match?.[1]);
};

const measureBand = (inputPath: string, frequency: number): number => {
  const result = runCommand('ffmpeg', [
    '-i',
    inputPath,
    '-af',
    `bandpass=frequency=${frequency}:width_type=h:width=100,volumedetect`,
    '-f',
    'null',
    '-',
  ]);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return readVolume(result.stderr);
};

const measureSourceBand = (frequency: number): number => {
  const result = runCommand('ffmpeg', [
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${frequency}:sample_rate=48000:duration=2`,
    '-af',
    `bandpass=frequency=${frequency}:width_type=h:width=100,volumedetect`,
    '-f',
    'null',
    '-',
  ]);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return readVolume(result.stderr);
};

const readPacketTimestamps = (inputPath: string): number[] => {
  const result = runCommand('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'packet=pts_time',
    '-of',
    'json',
    inputPath,
  ]);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const packets = JSON.parse(result.stdout) as {
    packets: Array<{ pts_time?: string }>;
  };
  return packets.packets
    .map((packet) => Number(packet.pts_time))
    .filter(Number.isFinite);
};

const readFlashPositionMs = (inputPath: string): number => {
  const result = spawnSync(
    'ffmpeg',
    [
      '-i',
      inputPath,
      '-vf',
      'fps=5,scale=1:1,format=rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { timeout: 30000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const frames = result.stdout as Buffer;
  for (let frameIndex = 0; frameIndex < frames.length / 3; frameIndex++) {
    const red = frames[frameIndex * 3];
    const green = frames[frameIndex * 3 + 1];
    if (red > green + 80) return (frameIndex * 1000) / 5;
  }
  throw new Error('red flash was not found in the recording');
};

const readToneOnsetMs = (inputPath: string): number => {
  const result = runCommand('ffmpeg', [
    '-i',
    inputPath,
    '-af',
    'silencedetect=noise=-35dB:d=0.1',
    '-f',
    'null',
    '-',
  ]);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const match = result.stderr.match(/silence_end:\s*(\d+(?:\.\d+)?)/);
  expect(match).not.toBeNull();
  return Number(match?.[1]) * 1000;
};

const readBandOnsetMs = (inputPath: string, frequency: number): number => {
  const result = runCommand('ffmpeg', [
    '-i',
    inputPath,
    '-af',
    `bandpass=frequency=${frequency}:width_type=h:width=100,silencedetect=noise=-35dB:d=0.1`,
    '-f',
    'null',
    '-',
  ]);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const match = result.stderr.match(/silence_end:\s*(-?\d+(?:\.\d+)?)/);
  expect(match).not.toBeNull();
  return Number(match?.[1]) * 1000;
};

const readToneEndMs = (inputPath: string): number => {
  const result = runCommand('ffmpeg', [
    '-i',
    inputPath,
    '-af',
    'silencedetect=noise=-35dB:d=0.1',
    '-f',
    'null',
    '-',
  ]);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const matches = [
    ...result.stderr.matchAll(/silence_start:\s*(\d+(?:\.\d+)?)/g),
  ];
  expect(matches.length).toBeGreaterThan(0);
  return Number(matches[matches.length - 1][1]) * 1000;
};

const makeRawTone = (frequency: number, durationMs: number): Buffer => {
  const sampleCount = Math.floor((48000 * durationMs) / 1000);
  const samples = Buffer.alloc(sampleCount * 2);
  for (let index = 0; index < sampleCount; index += 1)
    samples.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * frequency * index) / 48000) * 12000),
      index * 2,
    );
  return samples;
};

const readFilterOriginsSeconds = (args: string[]): string[] => {
  const filterGraph = args[args.indexOf('-filter_complex') + 1];
  return [...filterGraph.matchAll(/asetpts=PTS-(\d+\.\d+)\/TB/g)].map(
    (match) => match[1],
  );
};

const replacePulseInputs = (
  args: string[],
  fifoPaths: string[],
  extraOffsetsSeconds: number[] = [],
): string[] => {
  const replaced = [...args];
  const originsSeconds = readFilterOriginsSeconds(args);
  let fifoIndex = 0;
  for (let index = 0; index < replaced.length; index += 1) {
    if (replaced[index] !== 'pulse') continue;
    expect(replaced[index - 1]).toBe('-f');
    expect(replaced[index + 1]).toBe('-i');
    replaced[index] = 's16le';
    replaced.splice(
      index + 1,
      2,
      '-probesize',
      '32',
      '-analyzeduration',
      '0',
      '-itsoffset',
      String(
        Number(originsSeconds[fifoIndex]) +
          (extraOffsetsSeconds[fifoIndex] ?? 0),
      ),
      '-ar',
      '48000',
      '-ac',
      '1',
      '-i',
      fifoPaths[fifoIndex],
    );
    fifoIndex += 1;
    index += 7;
  }
  expect(fifoIndex).toBe(fifoPaths.length);
  expect(originsSeconds).toHaveLength(fifoPaths.length);
  return replaced;
};

const createVideoFrame = async (
  directory: string,
  color = 'black',
): Promise<Buffer> => {
  const framePath = join(directory, 'frame.jpg');
  const result = runCommand('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=320x240`,
    '-frames:v',
    '1',
    framePath,
  ]);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return readFile(framePath);
};

const writeFifo = async (
  fifoPath: string,
  chunks: Array<{ data: Buffer; delayMs: number }>,
  writers: Set<ReturnType<typeof createWriteStream>>,
  mayClose: Promise<void> = Promise.resolve(),
): Promise<void> => {
  const stream = createWriteStream(fifoPath);
  writers.add(stream);
  stream.on('error', () => undefined);
  const closed = once(stream, 'close').catch(() => undefined);
  await Promise.race([once(stream, 'open').catch(() => undefined), closed]);
  const startedAt = Date.now();
  let writtenBytes = 0;
  let mayCloseSettled = false;
  const mayCloseCompletion = mayClose.then(
    () => {
      mayCloseSettled = true;
    },
    (error: unknown) => {
      mayCloseSettled = true;
      throw error;
    },
  );
  for (const chunk of chunks) {
    if (stream.destroyed) break;
    if (chunk.delayMs > 0)
      await new Promise((resolve) => setTimeout(resolve, chunk.delayMs));
    for (let offset = 0; offset < chunk.data.length; offset += 1920) {
      if (stream.destroyed) break;
      const waitMs = startedAt + (writtenBytes / 2 / 48000) * 1000 - Date.now();
      if (waitMs > 0)
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      const data = chunk.data.subarray(offset, offset + 1920);
      stream.write(data);
      writtenBytes += data.length;
    }
  }
  try {
    while (!stream.destroyed && !mayCloseSettled) {
      const waitMs = startedAt + (writtenBytes / 2 / 48000) * 1000 - Date.now();
      if (waitMs > 0)
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (stream.destroyed || mayCloseSettled) break;
      stream.write(Buffer.alloc(1920));
      writtenBytes += 1920;
    }
    await mayCloseCompletion;
  } finally {
    stream.end();
    await closed;
  }
};

const waitForAudioProgress = (
  process: ChildProcess,
  minimumOutTimeUs: number,
): Promise<void> =>
  new Promise((resolve, reject) => {
    let progressOutput = '';
    let latestOutTimeUs = -1;
    const timeout = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `Timed out waiting for audio ffmpeg progress at ${minimumOutTimeUs} microseconds; latest was ${latestOutTimeUs}`,
        ),
      );
    }, 60000);
    const onData = (chunk: Buffer): void => {
      progressOutput += chunk.toString();
      const progressValues = [
        ...progressOutput.matchAll(/out_time_us=(\d+)/g),
      ].map((match) => Number(match[1]));
      for (const match of progressOutput.matchAll(
        /out_time=(\d+):(\d{2}):(\d+(?:\.\d+)?)/g,
      ))
        progressValues.push(
          (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) *
            1_000_000,
        );
      progressOutput = progressOutput.slice(-100);
      latestOutTimeUs = Math.max(latestOutTimeUs, ...progressValues);
      if (progressValues.some((outTimeUs) => outTimeUs >= minimumOutTimeUs)) {
        cleanup();
        resolve();
      }
    };
    const onClose = (): void => {
      cleanup();
      reject(
        new Error(
          `Audio ffmpeg exited before reporting progress at ${minimumOutTimeUs} microseconds`,
        ),
      );
    };
    const cleanup = (): void => {
      clearTimeout(timeout);
      process.stderr?.off('data', onData);
      process.off('close', onClose);
    };
    process.stderr?.on('data', onData);
    process.once('close', onClose);
  });

type RecorderHarness = {
  directory: string;
  events: string[];
  cdp: FakeCdpSession;
  recorder: CdpTabMeetingRecorder;
  audioSpawned: Promise<void>;
  audioFinished: () => Promise<void>;
  audioExited: () => Promise<void>;
  cleanup: () => Promise<void>;
};

const killOnceFileExists = async (
  process: ChildProcess,
  filePath: string,
): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const exists = await fsPromises.access(filePath).then(
      () => true,
      () => false,
    );
    if (exists) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  process.kill('SIGKILL');
};

const buildRealHarness = async (
  audioChunks: Array<{ data: Buffer; delayMs: number }>,
  breakAudio = false,
  stopTimeoutMs = 60000,
): Promise<RecorderHarness> => {
  const directory = await createTrackedDirectory('.cdp-recorder-');
  const fifoPaths = [
    join(directory, 'mic.fifo'),
    join(directory, 'speaker.fifo'),
  ];
  const writers = new Set<ReturnType<typeof createWriteStream>>();
  const writerPromises: Promise<void>[] = [];
  for (const fifoPath of fifoPaths) {
    const result = runCommand('mkfifo', [fifoPath]);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
  }
  const events: string[] = [];
  const cdp = new FakeCdpSession();
  const baseRecorder = new CdpTabMeetingRecorder(
    () => null,
    transcript(events),
  );
  const defaultSpawner = baseRecorder.spawnProcess;
  let resolveAudioSpawned: () => void = () => undefined;
  let audioFinished = Promise.resolve();
  let audioExited = Promise.resolve();
  const audioSpawned = new Promise<void>((resolve) => {
    resolveAudioSpawned = resolve;
  });
  const spawnProcess = (command: string, args: string[]): ChildProcess => {
    const isAudio = args.includes('meet_mic.monitor');
    const process = defaultSpawner(
      command,
      isAudio ? replacePulseInputs(args, fifoPaths) : args,
    );
    trackedProcesses.add(process);
    if (isAudio) {
      resolveAudioSpawned();
      audioExited = new Promise<void>((resolve) => {
        process.once('close', () => resolve());
      });
      const totalAudioBytes = audioChunks.reduce(
        (total, chunk) => total + chunk.data.length,
        0,
      );
      const minimumOutTimeUs = Math.floor(
        (totalAudioBytes / 2 / 48000) * 1_000_000,
      );
      const mayClose = breakAudio
        ? Promise.resolve()
        : waitForAudioProgress(process, minimumOutTimeUs);
      if (breakAudio) void killOnceFileExists(process, args[args.length - 1]);
      audioFinished = Promise.all(
        fifoPaths.map((fifoPath) => {
          const writerPromise = writeFifo(
            fifoPath,
            audioChunks,
            writers,
            mayClose,
          );
          writerPromises.push(writerPromise);
          return writerPromise;
        }),
      ).then(() => undefined);
    }
    return process;
  };
  const recorder = new CdpTabMeetingRecorder(
    () => new FakePage(cdp) as unknown as Page,
    transcript(events),
    spawnProcess,
    stopTimeoutMs,
  );
  return {
    directory,
    events,
    cdp,
    recorder,
    audioSpawned,
    audioFinished: () => audioFinished,
    audioExited: () => audioExited,
    cleanup: async () => {
      const drains = [...writers]
        .filter((writer) => !writer.closed)
        .map((writer) => {
          const drain = createReadStream(String(writer.path));
          drain.on('error', () => undefined);
          drain.resume();
          return drain;
        });
      for (const writer of writers) writer.destroy();
      await Promise.allSettled(writerPromises);
      for (const drain of drains) drain.destroy();
      await fsPromises.rm(directory, { recursive: true, force: true });
    },
  };
};

const emitFrames = (cdp: FakeCdpSession, frame: Buffer): void => {
  cdp.emit('Page.screencastFrame', {
    data: frame.toString('base64'),
    sessionId: 1,
  });
};

describe('CdpTabMeetingRecorder external audio ffmpeg contract', () => {
  it('records both monitor devices without changing either loudness', async () => {
    const directory = await createTrackedDirectory('.cdp-recorder-');
    const outputPath = join(directory, 'mixed.webm');
    const result = runCommand('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:sample_rate=48000:duration=2',
      '-filter_complex',
      'amix=inputs=2:duration=longest:dropout_transition=0,volume=2',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      outputPath,
    ]);
    try {
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(
        Math.abs(measureBand(outputPath, 440) - measureSourceBand(440)),
      ).toBeLessThan(3);
      expect(
        Math.abs(measureBand(outputPath, 880) - measureSourceBand(880)),
      ).toBeLessThan(3);
      const silentResult = runCommand('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=mono',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=2',
        '-filter_complex',
        'amix=inputs=2:duration=longest:dropout_transition=0,volume=2',
        '-c:a',
        'libopus',
        '-t',
        '2',
        '-f',
        'webm',
        join(directory, 'silent.webm'),
      ]);
      expect(silentResult.status).toBe(0);
    } finally {
      await fsPromises.rm(directory, { recursive: true, force: true });
    }
  });

  it('writes audio packets with regularly advancing timestamps', async () => {
    const directory = await createTrackedDirectory('.cdp-recorder-');
    const outputPath = join(directory, 'mixed.webm');
    const result = runCommand('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-filter_complex',
      'amix=inputs=2:duration=longest:dropout_transition=0,volume=2',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      outputPath,
    ]);
    try {
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      const timestamps = readPacketTimestamps(outputPath);
      expect(timestamps.length).toBeGreaterThan(5);
      const intervals = timestamps
        .slice(1)
        .map((timestamp, index) => timestamp - timestamps[index]);
      expect(intervals.every((interval) => interval > 0)).toBe(true);
      expect(Math.max(...intervals) - Math.min(...intervals)).toBeLessThan(
        0.01,
      );
    } finally {
      await fsPromises.rm(directory, { recursive: true, force: true });
    }
  });
});

const makeRawSilence = (durationMs: number): Buffer =>
  Buffer.alloc(Math.floor((48000 * durationMs) / 1000) * 2);

describe('CdpTabMeetingRecorder origin-aligned capture', () => {
  it('starts both tones at the same absolute moment when the two inputs begin at different times', async () => {
    const directory = await createTrackedDirectory('.cdp-recorder-');
    const fifoPaths = [
      join(directory, 'mic.fifo'),
      join(directory, 'speaker.fifo'),
    ];
    for (const fifoPath of fifoPaths) {
      const result = runCommand('mkfifo', [fifoPath]);
      expect(result.status).toBe(0);
    }
    const originAtMs = 1767000000000;
    const toneStartOffsetMs = 1500;
    const outputPath = join(directory, 'aligned.webm');
    const captureArguments = replacePulseInputs(
      buildExternalAudioCaptureArguments({
        audioInputPath: outputPath,
        originAtMs,
      }),
      fifoPaths,
      [0.2, 1.0],
    ).filter((argument) => argument !== '-re');
    const ffmpeg = spawn('ffmpeg', captureArguments, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    trackedProcesses.add(ffmpeg);
    let stderr = '';
    ffmpeg.stderr?.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-4000);
    });
    const exited = once(ffmpeg, 'close');
    const writers = new Set<ReturnType<typeof createWriteStream>>();
    await Promise.all([
      writeFifo(
        fifoPaths[0],
        [
          {
            data: Buffer.concat([
              makeRawSilence(toneStartOffsetMs - 200),
              makeRawTone(440, 1000),
            ]),
            delayMs: 0,
          },
        ],
        writers,
      ),
      writeFifo(
        fifoPaths[1],
        [
          {
            data: Buffer.concat([
              makeRawSilence(toneStartOffsetMs - 1000),
              makeRawTone(880, 1000),
            ]),
            delayMs: 0,
          },
        ],
        writers,
      ),
    ]);
    const [exitCode] = await exited;
    expect({ exitCode, stderr: exitCode === 0 ? '' : stderr }).toEqual({
      exitCode: 0,
      stderr: '',
    });
    const tone440Ms = readBandOnsetMs(outputPath, 440);
    const tone880Ms = readBandOnsetMs(outputPath, 880);
    expect(Math.abs(tone440Ms - toneStartOffsetMs)).toBeLessThanOrEqual(50);
    expect(Math.abs(tone880Ms - toneStartOffsetMs)).toBeLessThanOrEqual(50);
    expect(Math.abs(tone440Ms - tone880Ms)).toBeLessThanOrEqual(50);
  });
});

describe('CdpTabMeetingRecorder real ffmpeg finalization', () => {
  it('saves one playable mp4 with video and audio and removes intermediates after stop', async () => {
    const harness = await buildRealHarness([
      { data: makeRawTone(440, 2500), delayMs: 0 },
    ]);
    const outputPath = join(harness.directory, 'recording.mp4');
    try {
      const frame = await createVideoFrame(harness.directory);
      await harness.recorder.start(outputPath);
      emitFrames(harness.cdp, frame);
      await harness.audioSpawned;
      await harness.audioFinished();
      await harness.recorder.stop();
      const probe = runCommand('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type',
        '-of',
        'json',
        outputPath,
      ]);
      expect(probe.status).toBe(0);
      expect(JSON.parse(probe.stdout).streams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ codec_type: 'video' }),
          expect.objectContaining({ codec_type: 'audio' }),
        ]),
      );
      await expect(fsPromises.access(outputPath)).resolves.toBeUndefined();
      await expect(
        fsPromises.access(`${outputPath}.video.mkv`),
      ).rejects.toThrow();
      await expect(
        fsPromises.access(`${outputPath}.audio.webm`),
      ).rejects.toThrow();
      expect(harness.events).toContain(`Recording saved: ${outputPath}`);
    } finally {
      await harness.recorder.stop().catch(() => undefined);
      await harness.cleanup();
    }
  });

  it('reports an audio capture failure instead of blaming mux when audio ffmpeg dies', async () => {
    const harness = await buildRealHarness(
      [{ data: makeRawTone(440, 2000), delayMs: 0 }],
      true,
      2000,
    );
    const outputPath = join(harness.directory, 'recording.mp4');
    try {
      const frame = await createVideoFrame(harness.directory);
      await harness.recorder.start(outputPath);
      emitFrames(harness.cdp, frame);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await expect(harness.recorder.stop()).rejects.toThrow();
      expect(
        harness.events.some((event) => event.includes('audio capture')),
      ).toBe(true);
      expect(
        harness.events.some((event) => event.includes('mux ffmpeg exited')),
      ).toBe(false);
      await expect(
        fsPromises.access(`${outputPath}.video.mkv`),
      ).resolves.toBeUndefined();
      await expect(
        fsPromises.access(`${outputPath}.audio.webm`),
      ).resolves.toBeUndefined();
    } finally {
      await harness.recorder.stop().catch(() => undefined);
      await harness.cleanup();
    }
  });
});

describe('CdpTabMeetingRecorder delayed audio delivery', () => {
  it('does not insert silence when delivery stalls and then arrives as a backlog', async () => {
    const tone = makeRawTone(440, 2200);
    const harness = await buildRealHarness([
      { data: tone.subarray(0, (48000 * 2 * 700) / 1000), delayMs: 0 },
      {
        data: tone.subarray(
          (48000 * 2 * 700) / 1000,
          (48000 * 2 * 1000) / 1000,
        ),
        delayMs: 300,
      },
      { data: tone.subarray((48000 * 2 * 1000) / 1000), delayMs: 0 },
    ]);
    const outputPath = join(harness.directory, 'recording.mp4');
    try {
      const frame = await createVideoFrame(harness.directory);
      await harness.recorder.start(outputPath);
      emitFrames(harness.cdp, frame);
      await new Promise((resolve) => setTimeout(resolve, 1800));
      await harness.audioFinished();
      await harness.recorder.stop();
      const result = runCommand('ffmpeg', [
        '-i',
        outputPath,
        '-af',
        'silencedetect=noise=-45dB:d=0.15',
        '-f',
        'null',
        '-',
      ]);
      expect(result.status).toBe(0);
      expect(result.stderr).not.toMatch(/silence_duration:\s*0\.3/);
    } finally {
      await harness.recorder.stop().catch(() => undefined);
      await harness.cleanup();
    }
  });
});

describe('CdpTabMeetingRecorder mux alignment', () => {
  it.each([-600, 600])(
    'aligns flash and tone when audio starts %d ms from video capture',
    async (audioOffsetMs) => {
      const directory = await createTrackedDirectory('.mux-alignment-');
      const videoInputPath = join(directory, 'video.mkv');
      const audioInputPath = join(directory, 'audio.webm');
      const outputFilePath = join(directory, 'output.mp4');
      try {
        const video = runCommand('ffmpeg', [
          '-y',
          '-f',
          'lavfi',
          '-i',
          `color=c=black:s=320x240:r=25:d=3,drawbox=x=0:y=0:w=320:h=240:color=red:t=fill:enable='between(t,1,1.08)'`,
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          videoInputPath,
        ]);
        const audio = runCommand('ffmpeg', [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=880:sample_rate=48000:duration=1',
          '-af',
          `adelay=${1000 - audioOffsetMs}|${1000 - audioOffsetMs},apad=whole_dur=3`,
          '-c:a',
          'libopus',
          audioInputPath,
        ]);
        expect(video.status).toBe(0);
        expect(audio.status).toBe(0);
        const mux = runCommand(
          'ffmpeg',
          buildTabRecordingMuxArguments({
            videoInputPath,
            audioInputPath,
            outputFilePath,
            audioOffsetMs,
          }),
        );
        expect(mux.status).toBe(0);
        const flashPositionMs = readFlashPositionMs(outputFilePath);
        const toneOnsetMs = readToneOnsetMs(outputFilePath);
        const expectedPositionMs = audioOffsetMs < 0 ? 1600 : 1000;
        expect(
          Math.abs(flashPositionMs - expectedPositionMs),
        ).toBeLessThanOrEqual(200);
        expect(Math.abs(toneOnsetMs - expectedPositionMs)).toBeLessThanOrEqual(
          200,
        );
        if (audioOffsetMs < 0)
          expect(
            Math.abs(readToneEndMs(outputFilePath) - 2600),
          ).toBeLessThanOrEqual(200);
      } finally {
        await fsPromises.rm(directory, { recursive: true, force: true });
      }
    },
  );

  it('keeps a tone that occurs before the first video frame', async () => {
    const directory = await createTrackedDirectory('.mux-alignment-');
    const videoInputPath = join(directory, 'video.mkv');
    const audioInputPath = join(directory, 'audio.webm');
    const outputFilePath = join(directory, 'output.mp4');
    try {
      const video = runCommand('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        "color=c=black:s=320x240:r=25:d=3,drawbox=x=0:y=0:w=320:h=240:color=red:t=fill:enable='between(t,1,1.08)'",
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        videoInputPath,
      ]);
      const audio = runCommand('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=880:sample_rate=48000:duration=0.5',
        '-af',
        'apad=whole_dur=3',
        '-c:a',
        'libopus',
        audioInputPath,
      ]);
      expect(video.status).toBe(0);
      expect(audio.status).toBe(0);
      const mux = runCommand(
        'ffmpeg',
        buildTabRecordingMuxArguments({
          videoInputPath,
          audioInputPath,
          outputFilePath,
          audioOffsetMs: -600,
        }),
      );
      expect(mux.status).toBe(0);
      expect(measureBand(outputFilePath, 880)).toBeGreaterThan(-40);
      expect(readToneEndMs(outputFilePath)).toBeGreaterThanOrEqual(400);
    } finally {
      await fsPromises.rm(directory, { recursive: true, force: true });
    }
  });
});
