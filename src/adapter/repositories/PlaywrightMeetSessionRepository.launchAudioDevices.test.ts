import { chromium, Page } from 'playwright';
import { EnvironmentVariableReader } from '../../domain/usecases/adapter-interfaces/EnvironmentVariableReader';
import { PlaywrightMeetSessionRepository } from './PlaywrightMeetSessionRepository';

const createRepository = (
  page: Page,
  options: Partial<
    ConstructorParameters<typeof PlaywrightMeetSessionRepository>[3]
  > = {},
  events: string[] = [],
  fakeAudioWav: string | null = null,
) => {
  const environmentVariableReader: EnvironmentVariableReader = {
    read: (name) => (name === 'MEET_FAKE_AUDIO_WAV' ? fakeAudioWav : null),
  };
  const repository = new PlaywrightMeetSessionRepository(
    { writeLine: () => undefined, event: (message) => events.push(message) },
    { generate: () => '654321' },
    environmentVariableReader,
    { headful: false, screenshotDir: '/tmp', ...options },
  );
  (repository as unknown as { page: Page }).page = page;
  return repository;
};

describe('PlaywrightMeetSessionRepository launch audio devices', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    {
      name: 'configured virtual microphone',
      voiceAudioDevices: {
        speakerSinkName: 'speaker',
        meetingAudioSourceName: 'meeting-source',
        micSinkName: 'mic-sink',
        micCaptureSourceName: 'mic-capture',
      },
      fakeAudioWav: null,
      expectedFakeDevice: false,
      expectedFakeAudioCapture: null,
    },
    {
      name: 'no virtual microphone or fake audio file',
      voiceAudioDevices: undefined,
      fakeAudioWav: null,
      expectedFakeDevice: true,
      expectedFakeAudioCapture: null,
    },
    {
      name: 'fake audio file',
      voiceAudioDevices: undefined,
      fakeAudioWav: '/tmp/fake-audio.wav',
      expectedFakeDevice: true,
      expectedFakeAudioCapture:
        '--use-file-for-fake-audio-capture=/tmp/fake-audio.wav%noloop',
    },
  ])(
    'passes the expected media launch flags for $name',
    async ({
      voiceAudioDevices,
      fakeAudioWav,
      expectedFakeDevice,
      expectedFakeAudioCapture,
    }) => {
      const page = {} as Page;
      const repository = createRepository(
        page,
        { voiceAudioDevices },
        [],
        fakeAudioWav,
      );
      const context = {
        grantPermissions: jest.fn(async () => undefined),
        newPage: jest.fn(async () => page),
      };
      const launchPersistentContext = jest
        .spyOn(chromium, 'launchPersistentContext')
        .mockResolvedValue(context as never);

      await repository.launch('/unused', null);

      const launchOptions = launchPersistentContext.mock.calls[0]?.[1];
      const args = launchOptions?.args ?? [];
      expect(args).toContain('--use-fake-ui-for-media-stream');
      expect(args.includes('--use-fake-device-for-media-stream')).toBe(
        expectedFakeDevice,
      );
      if (expectedFakeAudioCapture === null)
        expect(
          args.some((arg) =>
            arg.startsWith('--use-file-for-fake-audio-capture='),
          ),
        ).toBe(false);
      else expect(args).toContain(expectedFakeAudioCapture);
    },
  );

  it('reports when the configured virtual microphone is unavailable', async () => {
    let initScript: ((devices: unknown) => void) | null = null;
    const exposedReporter = jest.fn<void, [string]>();
    const page = {
      exposeFunction: async (
        name: string,
        callback: (message: string) => void,
      ): Promise<void> => {
        expect(name).toBe('reportMeetAudioTapFailure');
        exposedReporter.mockImplementation(callback);
      },
      addInitScript: async (
        script: (devices: unknown) => void,
      ): Promise<void> => {
        initScript = script;
      },
    };
    const events: string[] = [];
    const voiceAudioDevices = {
      speakerSinkName: 'speaker',
      meetingAudioSourceName: 'meeting-source',
      micSinkName: 'mic-sink',
      micCaptureSourceName: 'mic-capture',
    };
    const repository = createRepository(
      page as unknown as Page,
      { voiceAudioDevices },
      events,
    );

    await (
      repository as unknown as {
        installAudioRouting: (targetPage: unknown) => Promise<void>;
      }
    ).installAudioRouting(page);
    expect(initScript).not.toBeNull();
    const originalWindow = (globalThis as Record<string, unknown>).window;
    const originalDocument = (globalThis as Record<string, unknown>).document;
    const originalNavigator = (globalThis as Record<string, unknown>).navigator;
    const originalAudioNode = (globalThis as Record<string, unknown>).AudioNode;
    const originalAudioDestinationNode = (globalThis as Record<string, unknown>)
      .AudioDestinationNode;
    const originalHtmlMediaElement = (globalThis as Record<string, unknown>)
      .HTMLMediaElement;
    try {
      const windowObject: Record<string, unknown> = {
        reportMeetAudioTapFailure: exposedReporter,
      };
      windowObject.top = windowObject;
      (globalThis as Record<string, unknown>).window = windowObject;
      (globalThis as Record<string, unknown>).document = {
        addEventListener: () => undefined,
      };
      (globalThis as Record<string, unknown>).navigator = {
        mediaDevices: {
          enumerateDevices: async () => [],
          getUserMedia: async () => ({ getAudioTracks: () => [] }),
        },
      };
      (globalThis as Record<string, unknown>).AudioNode = class {
        connect(): this {
          return this;
        }
      };
      (globalThis as Record<string, unknown>).AudioDestinationNode = class {};
      (globalThis as Record<string, unknown>).HTMLMediaElement = class {
        async play(): Promise<void> {}
        async setSinkId(): Promise<void> {}
      };

      initScript!(voiceAudioDevices);
      const getUserMedia = (
        globalThis.navigator as unknown as {
          mediaDevices: {
            getUserMedia: (constraints: unknown) => Promise<unknown>;
          };
        }
      ).mediaDevices.getUserMedia;

      await expect(getUserMedia({ audio: true })).rejects.toThrow(
        'Virtual Meet microphone unavailable',
      );
      expect(exposedReporter).toHaveBeenCalledWith(
        expect.stringContaining('Virtual Meet microphone unavailable'),
      );
      expect(events).toEqual([
        expect.stringContaining('Virtual Meet microphone unavailable'),
      ]);
    } finally {
      (globalThis as Record<string, unknown>).window = originalWindow;
      (globalThis as Record<string, unknown>).document = originalDocument;
      (globalThis as Record<string, unknown>).navigator = originalNavigator;
      (globalThis as Record<string, unknown>).AudioNode = originalAudioNode;
      (globalThis as Record<string, unknown>).AudioDestinationNode =
        originalAudioDestinationNode;
      (globalThis as Record<string, unknown>).HTMLMediaElement =
        originalHtmlMediaElement;
    }
  });

  it('adds one blank video track while capturing audio without a bot image', async () => {
    let initScript: ((devices: unknown) => void) | null = null;
    const page = {
      exposeFunction: async (): Promise<void> => undefined,
      addInitScript: async (
        script: (devices: unknown) => void,
      ): Promise<void> => {
        initScript = script;
      },
    };
    const voiceAudioDevices = {
      speakerSinkName: 'speaker',
      meetingAudioSourceName: 'meeting-source',
      micSinkName: 'mic-sink',
      micCaptureSourceName: 'mic-capture',
    };
    const repository = createRepository(page as unknown as Page, {
      voiceAudioDevices,
    });
    await (
      repository as unknown as {
        installAudioRouting: (targetPage: unknown) => Promise<void>;
      }
    ).installAudioRouting(page);
    expect(initScript).not.toBeNull();

    const audioTrack = { kind: 'audio' };
    const videoTrack = { kind: 'video' };
    const capturedStream = {
      tracks: [audioTrack] as unknown[],
      getAudioTracks: () => [audioTrack],
      getVideoTracks: () => [],
      getTracks: () => [audioTrack],
      addTrack: function (track: unknown) {
        this.tracks.push(track);
      },
    };
    const canvasStream = {
      getVideoTracks: () => [videoTrack],
    };
    const requestedConstraints: unknown[] = [];
    let canvasCreationCount = 0;
    const originalWindow = (globalThis as Record<string, unknown>).window;
    const originalDocument = (globalThis as Record<string, unknown>).document;
    const originalNavigator = (globalThis as Record<string, unknown>).navigator;
    const originalMediaStream = (globalThis as Record<string, unknown>)
      .MediaStream;
    try {
      const windowObject: Record<string, unknown> = {
        __meetOutgoingAudioTracks: [],
        __meetOutgoingAudioTapFailures: [],
        reportMeetAudioTapFailure: () => undefined,
      };
      windowObject.top = windowObject;
      (globalThis as Record<string, unknown>).window = windowObject;
      (globalThis as Record<string, unknown>).document = {
        addEventListener: () => undefined,
        createElement: (tagName: string) => {
          expect(tagName).toBe('canvas');
          canvasCreationCount += 1;
          return { captureStream: () => canvasStream };
        },
      };
      (globalThis as Record<string, unknown>).navigator = {
        mediaDevices: {
          enumerateDevices: async () => [
            {
              kind: 'audioinput',
              label: voiceAudioDevices.micCaptureSourceName,
              deviceId: 'microphone-device-id',
            },
          ],
          getUserMedia: async (constraints: unknown) => {
            requestedConstraints.push(constraints);
            if (
              typeof constraints === 'object' &&
              constraints !== null &&
              'video' in constraints
            ) {
              throw new Error('video must not reach audio capture');
            }
            return capturedStream;
          },
        },
      };
      (globalThis as Record<string, unknown>).MediaStream = class {
        private readonly tracks: unknown[];

        constructor(tracks: unknown[]) {
          this.tracks = [...tracks];
        }

        getAudioTracks(): unknown[] {
          return this.tracks.filter((track) => track === audioTrack);
        }

        getVideoTracks(): unknown[] {
          return this.tracks.filter((track) => track === videoTrack);
        }

        getTracks(): unknown[] {
          return [...this.tracks];
        }
      };
      (globalThis as Record<string, unknown>).AudioNode = class {
        connect(): this {
          return this;
        }
      };
      (globalThis as Record<string, unknown>).AudioDestinationNode = class {};
      (globalThis as Record<string, unknown>).HTMLMediaElement = class {
        async play(): Promise<void> {}
        async setSinkId(): Promise<void> {}
      };

      initScript!(voiceAudioDevices);
      const result = await (
        globalThis.navigator as unknown as {
          mediaDevices: {
            getUserMedia: (constraints: unknown) => Promise<{
              getAudioTracks: () => unknown[];
              getVideoTracks: () => unknown[];
            }>;
          };
        }
      ).mediaDevices.getUserMedia({ audio: true, video: true });

      expect(requestedConstraints).toHaveLength(1);
      expect(requestedConstraints[0]).toHaveProperty('audio');
      expect(requestedConstraints[0]).not.toHaveProperty('video');
      expect(result.getAudioTracks()).toHaveLength(1);
      expect(result.getVideoTracks()).toHaveLength(1);
      expect(canvasCreationCount).toBe(1);
    } finally {
      (globalThis as Record<string, unknown>).window = originalWindow;
      (globalThis as Record<string, unknown>).document = originalDocument;
      (globalThis as Record<string, unknown>).navigator = originalNavigator;
      (globalThis as Record<string, unknown>).MediaStream = originalMediaStream;
      delete (globalThis as Record<string, unknown>).AudioNode;
      delete (globalThis as Record<string, unknown>).AudioDestinationNode;
      delete (globalThis as Record<string, unknown>).HTMLMediaElement;
    }
  });

  it('captures audio without creating a canvas when video is not requested', async () => {
    let initScript: ((devices: unknown) => void) | null = null;
    const page = {
      exposeFunction: async (): Promise<void> => undefined,
      addInitScript: async (
        script: (devices: unknown) => void,
      ): Promise<void> => {
        initScript = script;
      },
    };
    const voiceAudioDevices = {
      speakerSinkName: 'speaker',
      meetingAudioSourceName: 'meeting-source',
      micSinkName: 'mic-sink',
      micCaptureSourceName: 'mic-capture',
    };
    const repository = createRepository(page as unknown as Page, {
      voiceAudioDevices,
    });
    await (
      repository as unknown as {
        installAudioRouting: (targetPage: unknown) => Promise<void>;
      }
    ).installAudioRouting(page);
    expect(initScript).not.toBeNull();

    const audioTrack = { kind: 'audio' };
    const capturedStream = {
      getAudioTracks: () => [audioTrack],
      getVideoTracks: () => [],
      getTracks: () => [audioTrack],
    };
    const requestedConstraints: unknown[] = [];
    let canvasCreationCount = 0;
    const originalWindow = (globalThis as Record<string, unknown>).window;
    const originalDocument = (globalThis as Record<string, unknown>).document;
    const originalNavigator = (globalThis as Record<string, unknown>).navigator;
    try {
      const windowObject: Record<string, unknown> = {
        __meetOutgoingAudioTracks: [],
        __meetOutgoingAudioTapFailures: [],
        reportMeetAudioTapFailure: () => undefined,
      };
      windowObject.top = windowObject;
      (globalThis as Record<string, unknown>).window = windowObject;
      (globalThis as Record<string, unknown>).document = {
        addEventListener: () => undefined,
        createElement: () => {
          canvasCreationCount += 1;
          throw new Error('canvas must not be created');
        },
      };
      (globalThis as Record<string, unknown>).navigator = {
        mediaDevices: {
          enumerateDevices: async () => [
            {
              kind: 'audioinput',
              label: voiceAudioDevices.micCaptureSourceName,
              deviceId: 'microphone-device-id',
            },
          ],
          getUserMedia: async (constraints: unknown) => {
            requestedConstraints.push(constraints);
            return capturedStream;
          },
        },
      };
      (globalThis as Record<string, unknown>).AudioNode = class {
        connect(): this {
          return this;
        }
      };
      (globalThis as Record<string, unknown>).AudioDestinationNode = class {};
      (globalThis as Record<string, unknown>).HTMLMediaElement = class {
        async play(): Promise<void> {}
        async setSinkId(): Promise<void> {}
      };

      initScript!(voiceAudioDevices);
      const result = await (
        globalThis.navigator as unknown as {
          mediaDevices: {
            getUserMedia: (constraints: unknown) => Promise<{
              getAudioTracks: () => unknown[];
              getVideoTracks: () => unknown[];
            }>;
          };
        }
      ).mediaDevices.getUserMedia({ audio: true });

      expect(result).toBe(capturedStream);
      expect(requestedConstraints).toHaveLength(1);
      expect(requestedConstraints[0]).toHaveProperty('audio');
      expect(requestedConstraints[0]).not.toHaveProperty('video');
      expect(result.getVideoTracks()).toHaveLength(0);
      expect(canvasCreationCount).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).window = originalWindow;
      (globalThis as Record<string, unknown>).document = originalDocument;
      (globalThis as Record<string, unknown>).navigator = originalNavigator;
      delete (globalThis as Record<string, unknown>).AudioNode;
      delete (globalThis as Record<string, unknown>).AudioDestinationNode;
      delete (globalThis as Record<string, unknown>).HTMLMediaElement;
    }
  });
});
