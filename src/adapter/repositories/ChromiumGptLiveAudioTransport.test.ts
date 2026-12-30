import { Browser } from 'playwright';
import {
  ChromiumGptLiveAudioTransport,
  computeBilledSeconds,
  decideInputSpeechState,
  INPUT_SPEECH_RMS_THRESHOLD,
  INPUT_SPEECH_STOP_SILENCE_MS,
  resolveGptLiveBrowserLaunchOptions,
} from './ChromiumGptLiveAudioTransport';

describe('computeBilledSeconds', () => {
  it.each([
    { connectedAtMs: null, nowMs: 1000, reportedSeconds: null, expected: 0 },
    { connectedAtMs: 1000, nowMs: 1000, reportedSeconds: null, expected: 15 },
    { connectedAtMs: 1000, nowMs: 1621, reportedSeconds: null, expected: 15 },
    { connectedAtMs: 1000, nowMs: 1621, reportedSeconds: 22, expected: 22 },
    { connectedAtMs: 1000, nowMs: 21234, reportedSeconds: 0, expected: 21 },
  ])(
    'charges the WebRTC creation minimum and reported usage correctly',
    (testCase) => {
      expect(computeBilledSeconds(testCase)).toBe(testCase.expected);
    },
  );
});

describe('decideInputSpeechState', () => {
  it.each([
    {
      input: {
        speaking: false,
        lastVoiceAtMs: 0,
        rms: INPUT_SPEECH_RMS_THRESHOLD + 0.001,
        nowMs: 100,
      },
      expected: { speaking: true, lastVoiceAtMs: 100, transition: 'started' },
    },
    {
      input: {
        speaking: true,
        lastVoiceAtMs: 100,
        rms: 0,
        nowMs: 100 + INPUT_SPEECH_STOP_SILENCE_MS,
      },
      expected: { speaking: false, lastVoiceAtMs: 100, transition: 'stopped' },
    },
    {
      input: {
        speaking: true,
        lastVoiceAtMs: 100,
        rms: 0,
        nowMs: 100 + INPUT_SPEECH_STOP_SILENCE_MS - 1,
      },
      expected: { speaking: true, lastVoiceAtMs: 100, transition: null },
    },
    {
      input: {
        speaking: true,
        lastVoiceAtMs: 100,
        rms: 0,
        nowMs: 100 + 1260,
      },
      expected: { speaking: false, lastVoiceAtMs: 100, transition: 'stopped' },
    },
    {
      input: {
        speaking: true,
        lastVoiceAtMs: 100,
        rms: 0,
        nowMs: 100 + 1700,
      },
      expected: { speaking: false, lastVoiceAtMs: 100, transition: 'stopped' },
    },
    {
      input: {
        speaking: false,
        lastVoiceAtMs: 100,
        rms: INPUT_SPEECH_RMS_THRESHOLD + 0.001,
        nowMs: 100 + 1261,
      },
      expected: {
        speaking: true,
        lastVoiceAtMs: 1361,
        transition: 'started',
      },
    },
  ])(
    'returns the required speech transition for $input',
    ({ input, expected }) => {
      expect(decideInputSpeechState(input)).toEqual(expected);
    },
  );
});

describe('resolveGptLiveBrowserLaunchOptions', () => {
  it('keeps headless Chrome audio enabled for the output sink', () => {
    const environment = { AUDIO_SINK: 'meet_mic' };

    expect(resolveGptLiveBrowserLaunchOptions(environment)).toEqual({
      channel: 'chrome',
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
      ignoreDefaultArgs: ['--mute-audio'],
      env: environment,
    });
  });
});

describe('ChromiumGptLiveAudioTransport billedSeconds across connections', () => {
  it('adds the seconds of a new connection to those billed before the close', async () => {
    let nowMs = 0;
    const page = {
      route: async () => undefined,
      goto: async () => undefined,
      exposeFunction: async () => undefined,
      evaluate: async () => 'offer-sdp',
      on: () => undefined,
      isClosed: () => false,
    };
    const transport = new ChromiumGptLiveAudioTransport({
      inputSourceName: 'input',
      outputSinkName: 'output',
      launchBrowser: async () =>
        ({
          newPage: async () => page,
          close: async () => undefined,
        }) as unknown as Browser,
      now: () => nowMs,
    });

    await transport.createSdpOffer();
    nowMs = 40000;
    await transport.close();
    await transport.createSdpOffer();
    nowMs = 70000;

    expect(transport.billedSeconds()).toBe(70);
  });
});

describe('ChromiumGptLiveAudioTransport inbound audio statistics', () => {
  const statistics = {
    jitterBufferDelay: 12.5,
    jitterBufferEmittedCount: 96000,
    jitterBufferTargetDelay: 8.25,
    totalSamplesReceived: 144000,
    concealedSamples: 480,
    packetsLost: 3,
    audioLevel: 0.25,
  };

  const audioNode = () => ({
    port: {},
    gain: { value: 0 },
    fftSize: 0,
    connect: (target: unknown) => target,
    disconnect: () => undefined,
    getFloatTimeDomainData: () => undefined,
  });

  class FakeAudioContext {
    destination = {};
    audioWorklet = { addModule: async () => undefined };
    createMediaStreamSource = audioNode;
    createAnalyser = audioNode;
    createGain = audioNode;
    resume = async () => undefined;
    close = async () => undefined;
  }

  const installGlobals = (fakes: Record<string, unknown>) => {
    const originals = [
      ...Object.keys(fakes),
      'receiveLiveEvent',
      'applyAnswer',
      'sendLiveEvent',
      'stopInputSpeechPolling',
      'stopOutputSpeechPolling',
    ].map((name) => ({
      name,
      descriptor: Object.getOwnPropertyDescriptor(globalThis, name),
    }));
    for (const [name, value] of Object.entries(fakes))
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value,
      });
    return () => {
      for (const { name, descriptor } of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    };
  };

  it('applies output muting to the model audio element without disconnecting its analyser', async () => {
    const audioElements: { muted: boolean; play: () => Promise<void> }[] = [];
    let outputSources = 0;
    const audioNode = () => ({
      port: {},
      gain: { value: 0 },
      fftSize: 0,
      connect: (target: unknown) => target,
      disconnect: () => undefined,
      getFloatTimeDomainData: () => undefined,
    });
    class FakeAudioContext {
      destination = {};
      audioWorklet = { addModule: async () => undefined };
      createMediaStreamSource = () => {
        outputSources += 1;
        return audioNode();
      };
      createAnalyser = audioNode;
      createGain = audioNode;
      resume = async () => undefined;
      close = async () => undefined;
    }
    class FakePeerConnection {
      iceGatheringState = 'complete';
      localDescription: { sdp: string } | null = null;
      ontrack: ((event: { track: unknown }) => void) | null = null;
      channel = { readyState: 'open', onopen: undefined };
      createDataChannel = () => this.channel;
      addTrack = () => undefined;
      createOffer = async () => ({ sdp: 'offer-sdp' });
      setLocalDescription = async () => {
        this.localDescription = { sdp: 'offer-sdp' };
      };
      setRemoteDescription = async () => undefined;
    }
    let peer: FakePeerConnection | null = null;
    const restore = installGlobals({
      window: globalThis,
      navigator: {
        mediaDevices: {
          enumerateDevices: async () => [
            { kind: 'audioinput', label: 'input', deviceId: 'in' },
            { kind: 'audiooutput', label: 'output', deviceId: 'out' },
          ],
          getUserMedia: async () => ({
            getTracks: () => [{}],
            getAudioTracks: () => [{}],
          }),
        },
      },
      document: {
        createElement: () => {
          const element = {
            muted: false,
            setSinkId: async () => undefined,
            play: async () => undefined,
          };
          audioElements.push(element);
          return element;
        },
        body: { append: () => undefined },
      },
      AudioContext: FakeAudioContext,
      AudioWorkletNode: function () {
        return audioNode();
      },
      MediaStream: function () {
        return {};
      },
      RTCPeerConnection: function () {
        peer = new FakePeerConnection();
        return peer;
      },
      requestAnimationFrame: () => 0,
    });
    try {
      const page = {
        route: async () => undefined,
        goto: async () => undefined,
        exposeFunction: async (name: string, handler: unknown) => {
          Object.defineProperty(globalThis, name, {
            configurable: true,
            writable: true,
            value: handler,
          });
        },
        evaluate: async (
          script: (argument: unknown) => unknown,
          argument: unknown,
        ) => script(argument),
        on: () => undefined,
        isClosed: () => false,
      };
      const transport = new ChromiumGptLiveAudioTransport({
        inputSourceName: 'input',
        outputSinkName: 'output',
        launchBrowser: async () =>
          ({
            newPage: async () => page,
            close: async () => undefined,
          }) as unknown as Browser,
        now: () => 0,
      });
      await transport.createSdpOffer();
      const setOutputMuted = (
        transport as unknown as { setOutputMuted: (muted: boolean) => void }
      ).setOutputMuted;
      setOutputMuted.call(transport, true);
      (peer as unknown as FakePeerConnection).ontrack?.({ track: {} });

      expect(audioElements[0].muted).toBe(true);
      expect(outputSources).toBe(2);
      setOutputMuted.call(transport, false);
      expect(audioElements[0].muted).toBe(false);
    } finally {
      restore();
    }
  });

  it('reports the inbound audio statistics once a second until closed', async () => {
    const report = new Map<string, Record<string, unknown>>([
      ['out', { type: 'outbound-rtp', kind: 'audio', packetsLost: 99 }],
      [
        'in',
        {
          type: 'inbound-rtp',
          kind: 'audio',
          trackIdentifier: 'remote-track',
          ...statistics,
        },
      ],
    ]);
    const peers: FakePeerConnection[] = [];
    class FakePeerConnection {
      iceGatheringState = 'complete';
      connectionState = 'connected';
      localDescription: { sdp: string } | null = null;
      ontrack: ((event: unknown) => void) | null = null;
      channel: { readyState: string; onopen?: () => void } = {
        readyState: 'open',
      };
      constructor() {
        peers.push(this);
      }
      createDataChannel = () => this.channel;
      addTrack = () => undefined;
      addTransceiver = () => undefined;
      addEventListener = () => undefined;
      createOffer = async () => ({ sdp: 'offer-sdp' });
      setLocalDescription = async () => {
        this.localDescription = { sdp: 'offer-sdp' };
      };
      setRemoteDescription = async () => undefined;
      getStats = async () => report;
      close = () => undefined;
    }
    const track = { kind: 'audio', stop: () => undefined };
    jest.useFakeTimers();
    const restore = installGlobals({
      window: globalThis,
      navigator: {
        mediaDevices: {
          enumerateDevices: async () => [
            { kind: 'audioinput', label: 'input', deviceId: 'in' },
            { kind: 'audiooutput', label: 'output', deviceId: 'out' },
          ],
          getUserMedia: async () => ({
            getTracks: () => [track],
            getAudioTracks: () => [track],
          }),
        },
      },
      document: {
        createElement: () => ({
          setSinkId: async () => undefined,
          play: async () => undefined,
        }),
        body: { append: () => undefined },
      },
      AudioContext: FakeAudioContext,
      AudioWorkletNode: function () {
        return audioNode();
      },
      MediaStream: function () {
        return {};
      },
      RTCPeerConnection: FakePeerConnection,
      requestAnimationFrame: () => 0,
    });
    try {
      const page = {
        route: async () => undefined,
        goto: async () => undefined,
        exposeFunction: async (name: string, handler: unknown) => {
          Object.defineProperty(globalThis, name, {
            configurable: true,
            writable: true,
            value: handler,
          });
        },
        evaluate: async (
          script: (argument: unknown) => unknown,
          argument: unknown,
        ) => script(argument),
        on: () => undefined,
        isClosed: () => false,
      };
      const transport = new ChromiumGptLiveAudioTransport({
        inputSourceName: 'input',
        outputSinkName: 'output',
        launchBrowser: async () =>
          ({
            newPage: async () => page,
            close: async () => undefined,
          }) as unknown as Browser,
        now: () => Date.now(),
      });
      const events: Record<string, unknown>[] = [];
      transport.onEvent((event) => events.push(event));
      const reported = () =>
        events.filter(
          (event) => event.type === 'local.inbound_audio.statistics',
        );
      await transport.createSdpOffer();
      await transport.applySdpAnswer('answer-sdp');
      peers[0].ontrack?.({ track, streams: [] });
      peers[0].channel.onopen?.();

      await jest.advanceTimersByTimeAsync(3000);

      expect(reported()).toHaveLength(3);
      for (const event of reported()) {
        expect(event).toMatchObject(statistics);
        expect(
          Object.keys(event).filter(
            (key) =>
              !['type', 'atMs', ...Object.keys(statistics)].includes(key),
          ),
        ).toEqual([]);
      }

      await transport.close();
      await jest.advanceTimersByTimeAsync(3000);
      expect(reported()).toHaveLength(3);
    } finally {
      restore();
      jest.useRealTimers();
    }
  });
});
