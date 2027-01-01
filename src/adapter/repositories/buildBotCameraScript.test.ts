import { buildBotCameraScript } from './buildBotCameraScript';

type FakeTrack = { kind: 'audio' | 'video'; id: string };

describe('buildBotCameraScript', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('creates a fitted canvas video stream and preserves audio from video requests', async () => {
    jest.useFakeTimers();
    const drawCalls: unknown[][] = [];
    const captureStreamCalls: number[] = [];
    const bitmap = { width: 400, height: 200 };
    const videoTrack: FakeTrack = { kind: 'video', id: 'canvas-video' };
    const audioTrack: FakeTrack = { kind: 'audio', id: 'microphone-audio' };
    const audioOnlyStream = {
      getAudioTracks: () => [audioTrack],
      getVideoTracks: () => [],
    };
    const streams: FakeTrack[][] = [];
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        clearRect: (...arguments_: unknown[]) => drawCalls.push(arguments_),
        drawImage: (...arguments_: unknown[]) => drawCalls.push(arguments_),
      }),
      captureStream: (frameRate: number) => {
        captureStreamCalls.push(frameRate);
        return { getVideoTracks: () => [videoTrack] };
      },
    };
    const originalNavigator = (globalThis as Record<string, unknown>).navigator;
    const originalDocument = (globalThis as Record<string, unknown>).document;
    const originalCreateImageBitmap = (globalThis as Record<string, unknown>)
      .createImageBitmap;
    const originalAtob = (globalThis as Record<string, unknown>).atob;
    const originalBlob = (globalThis as Record<string, unknown>).Blob;
    const originalMediaStream = (globalThis as Record<string, unknown>)
      .MediaStream;
    const atobCalls: string[] = [];
    const blobParts: unknown[][] = [];
    const originalGetUserMedia = jest.fn(async (constraints: unknown) => {
      expect(constraints).toEqual({ audio: { deviceId: 'microphone' } });
      return audioOnlyStream;
    });
    try {
      (globalThis as Record<string, unknown>).document = {
        createElement: (tagName: string) => {
          expect(tagName).toBe('canvas');
          return canvas;
        },
      };
      (globalThis as Record<string, unknown>).atob = (value: string) => {
        atobCalls.push(value);
        return 'decoded';
      };
      (globalThis as Record<string, unknown>).Blob = class {
        constructor(parts: unknown[]) {
          blobParts.push(parts);
        }
      };
      (globalThis as Record<string, unknown>).createImageBitmap = jest.fn(
        async () => bitmap,
      );
      (globalThis as Record<string, unknown>).MediaStream = class {
        constructor(tracks: FakeTrack[]) {
          streams.push(tracks);
        }
        getTracks = (): FakeTrack[] => streams.at(-1) ?? [];
      };
      (globalThis as Record<string, unknown>).navigator = {
        mediaDevices: { getUserMedia: originalGetUserMedia },
      };

      new Function(
        buildBotCameraScript({
          botImageDataUrl: 'data:image/png;base64,encoded-image',
        }),
      )();
      const getUserMedia = (
        globalThis.navigator as unknown as {
          mediaDevices: {
            getUserMedia: (constraints: unknown) => Promise<unknown>;
          };
        }
      ).mediaDevices.getUserMedia;

      const stream = await getUserMedia({
        audio: { deviceId: 'microphone' },
        video: { width: 1280 },
      });
      await Promise.resolve();

      expect(originalGetUserMedia).toHaveBeenCalledTimes(1);
      expect(atobCalls).toEqual(['encoded-image']);
      expect(blobParts).toHaveLength(1);
      expect(
        (globalThis as Record<string, unknown>).createImageBitmap,
      ).toHaveProperty('mock.calls', expect.any(Array));
      expect(
        ((globalThis as Record<string, unknown>).createImageBitmap as jest.Mock)
          .mock.calls,
      ).toHaveLength(1);
      expect(canvas.width).toBe(640);
      expect(canvas.height).toBe(480);
      expect(captureStreamCalls).toEqual([30]);
      expect(streams).toEqual([[videoTrack, audioTrack]]);
      expect(stream).toBeDefined();
      const drawImageCall = drawCalls.find(
        (call) => call[0] === bitmap,
      ) as unknown[];
      expect(drawImageCall).toBeDefined();
      expect(drawImageCall[3]).toBe(640);
      expect(drawImageCall[4]).toBe(320);
      expect(Number(drawImageCall[3]) / Number(drawImageCall[4])).toBe(2);

      jest.advanceTimersByTime(100);
      expect(
        drawCalls.filter((call) => call[0] === bitmap).length,
      ).toBeGreaterThan(1);
    } finally {
      (globalThis as Record<string, unknown>).navigator = originalNavigator;
      (globalThis as Record<string, unknown>).document = originalDocument;
      (globalThis as Record<string, unknown>).createImageBitmap =
        originalCreateImageBitmap;
      (globalThis as Record<string, unknown>).atob = originalAtob;
      (globalThis as Record<string, unknown>).Blob = originalBlob;
      (globalThis as Record<string, unknown>).MediaStream = originalMediaStream;
    }
  });

  it('passes through requests without video unchanged', async () => {
    const originalNavigator = (globalThis as Record<string, unknown>).navigator;
    const originalGetUserMedia = jest.fn(async (constraints: unknown) => ({
      constraints,
    }));
    try {
      (globalThis as Record<string, unknown>).navigator = {
        mediaDevices: { getUserMedia: originalGetUserMedia },
      };
      new Function(
        buildBotCameraScript({
          botImageDataUrl: 'data:image/jpeg;base64,image',
        }),
      )();
      const constraints = { audio: true };
      const result = await (
        globalThis.navigator as unknown as {
          mediaDevices: {
            getUserMedia: (input: unknown) => Promise<unknown>;
          };
        }
      ).mediaDevices.getUserMedia(constraints);

      expect(originalGetUserMedia).toHaveBeenCalledWith(constraints);
      expect(result).toEqual({ constraints });
    } finally {
      (globalThis as Record<string, unknown>).navigator = originalNavigator;
    }
  });
});
