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

type LiveWindow = Window &
  typeof globalThis & {
    applyAnswer: (answer: string) => Promise<void>;
    sendLiveEvent: (message: string) => void;
    receiveLiveEvent: (event: object) => Promise<void>;
  };

export class ChromiumGptLiveAudioTransport implements GptLiveAudioTransport {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private queuedEvents: Record<string, unknown>[] = [];
  private handlers: Array<(event: Record<string, unknown>) => void> = [];
  private connectedAtMs: number | null = null;
  private reportedSeconds: number | null = null;
  private frozenSeconds: number | null = null;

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
      async ({ inputSourceName, outputSinkName }) => {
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
        const peer = new RTCPeerConnection();
        for (const track of stream.getAudioTracks())
          peer.addTrack(track, stream);
        peer.ontrack = ({ track }) => {
          audio.srcObject = new MediaStream([track]);
          void audio.play();
        };
        const channel = peer.createDataChannel('oai-events');
        const queue: string[] = [];
        const bridge = window as LiveWindow;
        bridge.applyAnswer = (answer) =>
          peer.setRemoteDescription({ type: 'answer', sdp: answer });
        bridge.sendLiveEvent = (message) => {
          if (channel.readyState === 'open') channel.send(message);
          else queue.push(message);
        };
        channel.onopen = () => {
          for (const message of queue.splice(0)) channel.send(message);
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
    this.frozenSeconds ??
    computeBilledSeconds({
      connectedAtMs: this.connectedAtMs,
      nowMs: this.options.now(),
      reportedSeconds: this.reportedSeconds,
    });

  close = async (): Promise<void> => {
    if (this.frozenSeconds === null) this.frozenSeconds = this.billedSeconds();

    if (this.browser) await this.browser.close();
    this.browser = null;
    this.page = null;
  };
}
