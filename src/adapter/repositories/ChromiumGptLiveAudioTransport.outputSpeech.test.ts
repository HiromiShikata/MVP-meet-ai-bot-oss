import { Browser } from 'playwright';
import {
  ChromiumGptLiveAudioTransport,
  INPUT_SPEECH_RMS_THRESHOLD,
  INPUT_SPEECH_STOP_SILENCE_MS,
} from './ChromiumGptLiveAudioTransport';

describe('ChromiumGptLiveAudioTransport output speech level', () => {
  it('uses the worklet level stream for threshold transitions and releases it on close', async () => {
    const nodes: {
      port: {
        onmessage?: (event: { data: { rms: number; atMs: number } }) => void;
      };
      disconnect: jest.Mock;
    }[] = [];
    const contexts: { close: jest.Mock }[] = [];
    const audioNode = () => ({
      connect: (target: unknown) => target,
      disconnect: jest.fn(),
      gain: { value: 0 },
      fftSize: 0,
      getFloatTimeDomainData: () => undefined,
    });
    class FakeAudioContext {
      destination = {};
      audioWorklet = { addModule: async () => undefined };
      createMediaStreamSource = () => audioNode();
      createAnalyser = audioNode;
      createGain = audioNode;
      resume = async () => undefined;
      close = jest.fn(async () => undefined);

      constructor() {
        contexts.push(this);
      }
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
    const events: Record<string, unknown>[] = [];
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
    const restore = {
      window: globalThis.window,
      navigator: globalThis.navigator,
      document: globalThis.document,
      AudioContext: globalThis.AudioContext,
      AudioWorkletNode: globalThis.AudioWorkletNode,
      MediaStream: globalThis.MediaStream,
      RTCPeerConnection: globalThis.RTCPeerConnection,
      requestAnimationFrame: globalThis.requestAnimationFrame,
    };
    Object.assign(globalThis, {
      window: globalThis,
      navigator: {
        mediaDevices: {
          enumerateDevices: async () => [
            { kind: 'audioinput', label: 'input', deviceId: 'in' },
            { kind: 'audiooutput', label: 'output', deviceId: 'out' },
          ],
          getUserMedia: async () => ({ getAudioTracks: () => [{}] }),
        },
      },
      document: {
        createElement: () => ({
          muted: false,
          setSinkId: async () => undefined,
          play: async () => undefined,
        }),
        body: { append: () => undefined },
      },
      AudioContext: FakeAudioContext,
      AudioWorkletNode: function () {
        const node = {
          port: {},
          disconnect: jest.fn(),
        } as (typeof nodes)[number];
        nodes.push(node);
        return node;
      },
      MediaStream: function () {
        return {};
      },
      RTCPeerConnection: function () {
        peer = new FakePeerConnection();
        return peer;
      },
      requestAnimationFrame: jest.fn(() => 0),
    });
    try {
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
      transport.onEvent((event) => events.push(event));
      await transport.createSdpOffer();
      (peer as unknown as FakePeerConnection).ontrack?.({ track: {} });
      const outputNode = nodes[1];
      expect(outputNode).toBeDefined();
      if (outputNode === undefined) return;
      outputNode.port.onmessage?.({
        data: { rms: INPUT_SPEECH_RMS_THRESHOLD + 0.001, atMs: 100 },
      });
      outputNode.port.onmessage?.({
        data: { rms: 0, atMs: 100 + INPUT_SPEECH_STOP_SILENCE_MS - 1 },
      });
      outputNode.port.onmessage?.({
        data: { rms: 0, atMs: 100 + INPUT_SPEECH_STOP_SILENCE_MS },
      });
      outputNode.port.onmessage?.({
        data: { rms: INPUT_SPEECH_RMS_THRESHOLD + 0.001, atMs: 1000 },
      });

      expect(events.map((event) => event.type)).toEqual([
        'local.output_speech.started',
        'local.output_speech.stopped',
        'local.output_speech.started',
      ]);
      expect(globalThis.requestAnimationFrame).not.toHaveBeenCalled();
      await transport.close();
      expect(outputNode.disconnect).toHaveBeenCalled();
      expect(contexts[1].close).toHaveBeenCalled();
    } finally {
      Object.assign(globalThis, restore);
    }
  });
});
