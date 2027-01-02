import { Browser, Page } from 'playwright';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';

export const resolveGptLiveBrowserLaunchOptions = (
  environment: Record<string, string>,
) => ({
  channel: 'chrome' as const,
  headless: true as const,
  args: ['--autoplay-policy=no-user-gesture-required'],
  ignoreDefaultArgs: ['--mute-audio'],
  env: environment,
});

export const computeBilledSeconds = (input: {
  connectedAtMs: number | null;
  nowMs: number;
  reportedSeconds: number | null;
}): number => {
  if (input.connectedAtMs === null && input.reportedSeconds === null) return 0;
  return Math.max(
    15,
    input.connectedAtMs === null
      ? 0
      : Math.ceil((input.nowMs - input.connectedAtMs) / 1000),
    input.reportedSeconds ?? 0,
  );
};

export const INPUT_SPEECH_RMS_THRESHOLD = 0.01;
export const INPUT_SPEECH_STOP_SILENCE_MS = 400;

export const decideInputSpeechState = (input: {
  speaking: boolean;
  lastVoiceAtMs: number;
  rms: number;
  nowMs: number;
}): {
  speaking: boolean;
  lastVoiceAtMs: number;
  transition: 'started' | 'stopped' | null;
} => {
  if (input.rms > INPUT_SPEECH_RMS_THRESHOLD)
    return {
      speaking: true,
      lastVoiceAtMs: input.nowMs,
      transition: input.speaking ? null : 'started',
    };
  if (
    input.speaking &&
    input.nowMs - input.lastVoiceAtMs >= INPUT_SPEECH_STOP_SILENCE_MS
  )
    return {
      speaking: false,
      lastVoiceAtMs: input.lastVoiceAtMs,
      transition: 'stopped',
    };
  return {
    speaking: input.speaking,
    lastVoiceAtMs: input.lastVoiceAtMs,
    transition: null,
  };
};

type LiveWindow = Window &
  typeof globalThis & {
    applyAnswer: (answer: string) => Promise<void>;
    sendLiveEvent: (message: string) => void;
    receiveLiveEvent: (event: object) => Promise<void>;
    stopInputSpeechPolling: () => void;
    stopOutputSpeechPolling: () => void;
    setOutputMuted: (muted: boolean) => void;
    stopInboundAudioStatisticsPolling: () => void;
  };

export class ChromiumGptLiveAudioTransport implements GptLiveAudioTransport {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private queuedEvents: Record<string, unknown>[] = [];
  private handlers: Array<(event: Record<string, unknown>) => void> = [];
  private connectedAtMs: number | null = null;
  private reportedSeconds: number | null = null;
  private billedBeforeConnectionSeconds = 0;
  private outputMuted = false;

  setOutputMuted = (muted: boolean): void => {
    this.outputMuted = muted;
    void this.page?.evaluate((value) => {
      (window as LiveWindow).setOutputMuted(value);
    }, muted);
  };

  constructor(
    readonly options: {
      inputSourceName: string;
      outputSinkName: string;
      launchBrowser: () => Promise<Browser>;
      now: () => number;
    },
  ) {}

  createSdpOffer = async (): Promise<string> => {
    this.browser = await this.options.launchBrowser();
    const page = await this.browser.newPage({ permissions: ['microphone'] });
    const origin = 'http://localhost/';
    await page.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body></body>',
      }),
    );
    await page.goto(origin);
    await page.exposeFunction(
      'receiveLiveEvent',
      (event: Record<string, unknown>) => {
        const usage = event.usage as { seconds?: unknown } | null;
        if (
          (event.type === 'session.usage.updated' ||
            event.type === 'session.closed') &&
          typeof usage?.seconds === 'number' &&
          Number.isFinite(usage.seconds)
        )
          this.reportedSeconds = Math.max(
            this.reportedSeconds ?? 0,
            usage.seconds,
          );
        for (const handler of this.handlers) handler(event);
      },
    );
    const offer = await page.evaluate(
      async ({
        inputSourceName,
        outputSinkName,
        inputSpeechRmsThreshold,
        inputSpeechStopSilenceMs,
        outputMuted,
      }) => {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const input = devices.find(
          (device) =>
            device.kind === 'audioinput' && device.label === inputSourceName,
        );
        const output = devices.find(
          (device) =>
            device.kind === 'audiooutput' && device.label === outputSinkName,
        );
        if (!input || !output)
          throw new Error('Virtual voice devices unavailable');
        const audio = document.createElement('audio');
        audio.muted = outputMuted;
        document.body.append(audio);
        await audio.setSinkId(output.deviceId);
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: { exact: input.deviceId },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        const inputSpeechContext = new AudioContext();
        const workletSource = URL.createObjectURL(
          new Blob(
            [
              `class InputLevelProcessor extends AudioWorkletProcessor {
                process(inputs) {
                  const samples = inputs[0]?.[0] ?? [];
                  let sumSquares = 0;
                  for (const sample of samples) sumSquares += sample * sample;
                  this.port.postMessage({ rms: samples.length === 0 ? 0 : Math.sqrt(sumSquares / samples.length), atMs: currentTime * 1000 });
                  return true;
                }
              }
              registerProcessor('input-level-processor', InputLevelProcessor);`,
            ],
            { type: 'application/javascript' },
          ),
        );
        await inputSpeechContext.audioWorklet.addModule(workletSource);
        URL.revokeObjectURL(workletSource);
        const inputSpeechNode = new AudioWorkletNode(
          inputSpeechContext,
          'input-level-processor',
        );
        inputSpeechContext
          .createMediaStreamSource(stream)
          .connect(inputSpeechNode);
        const outputSpeechContext = new AudioContext();
        const outputWorkletSource = URL.createObjectURL(
          new Blob(
            [
              `class InputLevelProcessor extends AudioWorkletProcessor {
                process(inputs) {
                  const samples = inputs[0]?.[0] ?? [];
                  let sumSquares = 0;
                  for (const sample of samples) sumSquares += sample * sample;
                  this.port.postMessage({ rms: samples.length === 0 ? 0 : Math.sqrt(sumSquares / samples.length), atMs: currentTime * 1000 });
                  return true;
                }
              }
              registerProcessor('input-level-processor', InputLevelProcessor);`,
            ],
            { type: 'application/javascript' },
          ),
        );
        await outputSpeechContext.audioWorklet.addModule(outputWorkletSource);
        URL.revokeObjectURL(outputWorkletSource);
        const outputSpeechNode = new AudioWorkletNode(
          outputSpeechContext,
          'input-level-processor',
        );
        const outputSilenceGain = outputSpeechContext.createGain();
        outputSilenceGain.gain.value = 0;
        if (outputSpeechNode.connect)
          outputSpeechNode
            .connect(outputSilenceGain)
            .connect(outputSpeechContext.destination);
        let outputSpeechSource: MediaStreamAudioSourceNode | null = null;
        let outputSpeechSpeaking = false;
        let outputSpeechLastVoiceAtMs = 0;
        let inboundAudioStatisticsPolling = false;
        let inboundAudioStatisticsTimer: ReturnType<typeof setInterval> | null =
          null;
        outputSpeechNode.port.onmessage = ({
          data,
        }: MessageEvent<{ rms: number; atMs: number }>) => {
          const state = decideInputSpeechState({
            speaking: outputSpeechSpeaking,
            lastVoiceAtMs: outputSpeechLastVoiceAtMs,
            rms: data.rms,
            nowMs: data.atMs,
          });
          outputSpeechSpeaking = state.speaking;
          outputSpeechLastVoiceAtMs = state.lastVoiceAtMs;
          if (state.transition !== null)
            void (window as LiveWindow).receiveLiveEvent({
              type: `local.output_speech.${state.transition}`,
            });
        };
        let inputSpeechSpeaking = false;
        let inputSpeechLastVoiceAtMs = 0;
        const decideInputSpeechState = (input: {
          speaking: boolean;
          lastVoiceAtMs: number;
          rms: number;
          nowMs: number;
        }): {
          speaking: boolean;
          lastVoiceAtMs: number;
          transition: 'started' | 'stopped' | null;
        } => {
          if (input.rms > inputSpeechRmsThreshold)
            return {
              speaking: true,
              lastVoiceAtMs: input.nowMs,
              transition: input.speaking ? null : 'started',
            };
          if (
            input.speaking &&
            input.nowMs - input.lastVoiceAtMs >= inputSpeechStopSilenceMs
          )
            return {
              speaking: false,
              lastVoiceAtMs: input.lastVoiceAtMs,
              transition: 'stopped',
            };
          return {
            speaking: input.speaking,
            lastVoiceAtMs: input.lastVoiceAtMs,
            transition: null,
          };
        };
        inputSpeechNode.port.onmessage = ({
          data,
        }: MessageEvent<{ rms: number; atMs: number }>) => {
          const state = decideInputSpeechState({
            speaking: inputSpeechSpeaking,
            lastVoiceAtMs: inputSpeechLastVoiceAtMs,
            rms: data.rms,
            nowMs: data.atMs,
          });
          inputSpeechSpeaking = state.speaking;
          inputSpeechLastVoiceAtMs = state.lastVoiceAtMs;
          if (state.transition !== null)
            void (window as LiveWindow).receiveLiveEvent({
              type: `local.input_speech.${state.transition}`,
            });
        };
        const peer = new RTCPeerConnection();
        for (const track of stream.getAudioTracks())
          peer.addTrack(track, stream);
        peer.ontrack = ({ track }) => {
          const outputStream = new MediaStream([track]);
          outputSpeechSource =
            outputSpeechContext.createMediaStreamSource(outputStream);
          outputSpeechSource.connect(outputSpeechNode);
          void outputSpeechContext.resume();
          audio.srcObject = outputStream;
          void audio.play();
        };
        const channel = peer.createDataChannel('oai-events');
        const queue: string[] = [];
        const bridge = window as LiveWindow;
        bridge.stopInputSpeechPolling = () => {
          inputSpeechNode.disconnect();
          void inputSpeechContext.close();
        };
        bridge.stopOutputSpeechPolling = () => {
          outputSpeechSource?.disconnect();
          outputSpeechSource = null;
          outputSpeechNode.disconnect();
          void outputSpeechContext.close();
        };
        bridge.setOutputMuted = (muted) => {
          audio.muted = muted;
        };
        bridge.stopInboundAudioStatisticsPolling = () => {
          inboundAudioStatisticsPolling = false;
          if (inboundAudioStatisticsTimer !== null) {
            clearInterval(inboundAudioStatisticsTimer);
            inboundAudioStatisticsTimer = null;
          }
        };
        bridge.applyAnswer = (answer) =>
          peer.setRemoteDescription({ type: 'answer', sdp: answer });
        bridge.sendLiveEvent = (message) => {
          if (channel.readyState === 'open') channel.send(message);
          else queue.push(message);
        };
        channel.onopen = () => {
          for (const message of queue.splice(0)) channel.send(message);
          if (inboundAudioStatisticsTimer !== null) return;
          inboundAudioStatisticsPolling = true;
          inboundAudioStatisticsTimer = setInterval(() => {
            void peer
              .getStats()
              .then((report) => {
                if (!inboundAudioStatisticsPolling) return;
                for (const statistic of report.values()) {
                  if (
                    statistic.type !== 'inbound-rtp' ||
                    statistic.kind !== 'audio'
                  )
                    continue;
                  void bridge.receiveLiveEvent({
                    type: 'local.inbound_audio.statistics',
                    jitterBufferDelay: statistic.jitterBufferDelay,
                    jitterBufferEmittedCount:
                      statistic.jitterBufferEmittedCount,
                    jitterBufferTargetDelay: statistic.jitterBufferTargetDelay,
                    totalSamplesReceived: statistic.totalSamplesReceived,
                    concealedSamples: statistic.concealedSamples,
                    packetsLost: statistic.packetsLost,
                    audioLevel: statistic.audioLevel,
                  });
                  break;
                }
              })
              .catch((error: unknown) =>
                console.error(
                  `Inbound audio statistics failed: ${String(error)}`,
                ),
              );
          }, 1000);
        };
        channel.onmessage = ({ data }) => {
          let event: unknown;
          try {
            event = JSON.parse(data);
          } catch {
            return;
          }
          if (event && typeof event === 'object')
            void bridge.receiveLiveEvent(event);
        };
        await peer.setLocalDescription(await peer.createOffer());
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('ICE gathering timed out')),
            10000,
          );
          const check = () => {
            if (peer.iceGatheringState === 'complete') {
              clearTimeout(timer);
              resolve();
            }
          };
          peer.onicegatheringstatechange = check;
          check();
        });
        if (!peer.localDescription) throw new Error('Missing local SDP');
        return peer.localDescription.sdp;
      },
      {
        inputSourceName: this.options.inputSourceName,
        outputSinkName: this.options.outputSinkName,
        inputSpeechRmsThreshold: INPUT_SPEECH_RMS_THRESHOLD,
        inputSpeechStopSilenceMs: INPUT_SPEECH_STOP_SILENCE_MS,
        outputMuted: this.outputMuted,
      },
    );
    this.page = page;
    for (const event of this.queuedEvents.splice(0)) this.sendEvent(event);
    this.connectedAtMs = this.options.now();
    return offer;
  };

  applySdpAnswer = async (answer: string): Promise<void> => {
    if (!this.page) throw new Error('Missing WebRTC offer');
    await this.page.evaluate(
      (sdp) => (window as LiveWindow).applyAnswer(sdp),
      answer,
    );
  };

  sendEvent = (event: Record<string, unknown>): void => {
    const page = this.page;
    if (!page) {
      this.queuedEvents.push(event);
      return;
    }
    void page
      .evaluate(
        (message) => (window as LiveWindow).sendLiveEvent(message),
        JSON.stringify(event),
      )
      .catch(() => {
        if (!page.isClosed()) console.error('Live data channel send failed');
      });
  };

  onEvent = (handler: (event: Record<string, unknown>) => void): void => {
    this.handlers.push(handler);
  };

  billedSeconds = (): number =>
    this.billedBeforeConnectionSeconds +
    (this.connectedAtMs === null
      ? 0
      : computeBilledSeconds({
          connectedAtMs: this.connectedAtMs,
          nowMs: this.options.now(),
          reportedSeconds: this.reportedSeconds,
        }));

  close = async (): Promise<void> => {
    if (this.connectedAtMs !== null) {
      this.billedBeforeConnectionSeconds = this.billedSeconds();
      this.connectedAtMs = null;
    }

    this.reportedSeconds = null;

    if (this.page)
      await this.page
        .evaluate(() => {
          (window as LiveWindow).stopInputSpeechPolling();
          (window as LiveWindow).stopOutputSpeechPolling();
          (window as LiveWindow).stopInboundAudioStatisticsPolling();
        })
        .catch((error) =>
          console.error(`Input speech polling stop failed: ${String(error)}`),
        );

    if (this.browser) await this.browser.close();
    this.browser = null;
    this.page = null;
  };
}
