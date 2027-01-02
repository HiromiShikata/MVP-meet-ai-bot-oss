import { chmodSync } from 'fs';
import { join } from 'path';
import { Browser, BrowserContext, chromium, Page } from 'playwright';
import { GoogleCredential } from '../../domain/entities/GoogleCredential';
import { MeetControlsState } from '../../domain/entities/MeetControlsState';
import { TranscriptLine } from '../../domain/entities/TranscriptLine';
import { EnvironmentVariableReader } from '../../domain/usecases/adapter-interfaces/EnvironmentVariableReader';
import {
  MeetSessionRepository,
  MeetSignInResult,
} from '../../domain/usecases/adapter-interfaces/MeetSessionRepository';
import { TotpGenerator } from '../../domain/usecases/adapter-interfaces/TotpGenerator';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';
import { CaptionRow, CaptionRowTracker } from './CaptionRowTracker';
import {
  ensureOwnerOnlyDirectory,
  OWNER_ONLY_FILE_MODE,
} from './ownerOnlyFileSystem';
import { extractCaptionRows } from './extractCaptionRows';
import { releaseStaleChromeProfileLocks } from './ChromeProfileLockInspector';
import {
  isAskToJoinButtonLabel,
  isPlainJoinButtonLabel,
  parseOtherParticipantCountFromBadgeTexts,
  parseOtherParticipantCountFromPreJoinText,
} from './MeetParticipantTextParser';
import { VoiceAudioDevices } from '../../domain/usecases/adapter-interfaces/VoiceAudioDeviceRepository';
import { buildRecordingOverlayScript } from './buildRecordingOverlayScript';
import { RecordingScreenPresenter } from '../../domain/usecases/adapter-interfaces/RecordingScreenPresenter';
import { MeetParticipantDirectory } from '../../domain/usecases/adapter-interfaces/MeetParticipantDirectory';
import { buildBotCameraScript } from './buildBotCameraScript';

const EXISTING_DEVICE_LABELS = [
  'このデバイスでも参加',
  'Join on this device too',
];
const LONE_JOIN_LABELS = ['今すぐ参加', 'Join now'];
const TURN_OFF_MIC_LABELS = ['Turn off microphone', 'マイクをオフ'];
const TURN_OFF_CAM_LABELS = ['Turn off camera', 'カメラをオフ'];
const TURN_ON_CAM_LABELS = ['Turn on camera', 'カメラをオン'];
const CAPTION_TOGGLE_LABELS = [
  'Turn on captions',
  'Captions',
  '字幕をオン',
  '字幕',
];
const CAPTION_SETTINGS_LABELS = [
  '字幕設定を開く',
  'Caption settings',
  'Open caption settings',
];
const CAPTION_REGION_SELECTOR =
  '[aria-label="字幕"], [aria-label="Captions"], [aria-label="Live captions"]';
const DISMISS_LABELS = ['閉じる', 'Close', 'Got it', 'OK'];
const TRY_ANOTHER_WAY_LABELS = ['Try another way', '別の方法を試す'];
const AUTHENTICATOR_OPTION_LABELS = [
  'Get a verification code from the Google Authenticator app',
  'Google 認証システム アプリから確認コードを取得する',
];
const ADMISSION_SELECTORS = [
  'button[aria-label*="Leave call" i]',
  'button[aria-label*="通話から退出"]',
  'button[aria-label*="Meeting details" i]',
  'button[aria-label*="ミーティングの詳細"]',
];
const IN_CALL_SELECTOR =
  'button[aria-label*="Leave call" i], button[aria-label*="通話から退出"]';

export type PlaywrightMeetSessionOptions = {
  headful: boolean;
  screenshotDir: string | null;
  launchEnvironment?: Record<string, string>;
  voiceAudioDevices?: VoiceAudioDevices;
  facilitatorName?: string;
  companyName?: string;
  botImageDataUrl?: string | null;
  chromeCdpEndpoint?: string | null;
};

const SIGN_IN_POLL_MS = 500;
const SIGN_IN_DESTINATION_SETTLE_MS = 1000;
const SIGN_IN_FORM_SETTLE_MS = 3000;
const SIGN_IN_PAGE_SETTLE_MS = 15000;
const SIGN_IN_REDIRECT_LIMIT_MS = 30000;
const SIGN_IN_FORM_PATH_PREFIXES = [
  '/v3/signin/identifier',
  '/v3/signin/accountchooser',
  '/v3/signin/confirmidentifier',
  '/v3/signin/challenge/',
] as const;

export class PlaywrightMeetSessionRepository
  implements
    MeetSessionRepository,
    RecordingScreenPresenter,
    MeetParticipantDirectory
{
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private connectedOverCdp = false;
  private page: Page | null = null;
  private captionTimer: ReturnType<typeof setInterval> | null = null;
  private captionTracker: CaptionRowTracker | null = null;
  private captionOnLine: ((line: TranscriptLine) => void) | null = null;
  private captionExtractionFailureCount = 0;
  private captionExtractionStopped = false;

  constructor(
    readonly transcriptRepository: TranscriptRepository,
    readonly totpGenerator: TotpGenerator,
    readonly environmentVariableReader: EnvironmentVariableReader,
    readonly options: PlaywrightMeetSessionOptions,
  ) {}

  getPage = (): Page | null => this.page;

  launch = async (
    profileDir: string,
    profileDirectoryName: string | null,
  ): Promise<void> => {
    const endpoint = this.options.chromeCdpEndpoint;
    if (endpoint) {
      if (!this.browser || !this.browser.isConnected())
        this.browser = await chromium.connectOverCDP(endpoint);
      this.context = this.browser.contexts()[0];
      if (!this.context)
        throw new Error('Connected Chrome has no browser context');
      this.connectedOverCdp = true;
      if (this.page && !this.page.isClosed?.()) return;
      const browserSession = await this.browser.newBrowserCDPSession();
      const { targetId } = await browserSession.send('Target.createTarget', {
        url: 'about:blank',
        newWindow: true,
      });
      await browserSession.detach();
      const deadline = Date.now() + 60000;
      let meetingPage: Page | null = null;
      while (Date.now() < deadline) {
        for (const page of this.context.pages()) {
          const pageSession = await this.context.newCDPSession(page);
          try {
            const targetInfo = await pageSession.send('Target.getTargetInfo');
            if (targetInfo.targetInfo.targetId === targetId) {
              meetingPage = page;
              break;
            }
          } finally {
            await pageSession.detach();
          }
        }
        if (meetingPage) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!meetingPage)
        throw new Error(`Created Chrome target was not found: ${targetId}`);
      this.page = meetingPage;
      await this.installAudioRouting(meetingPage);
      await this.installBotCamera(meetingPage);
      return;
    }
    const removedLocks = releaseStaleChromeProfileLocks(profileDir);
    for (const lockName of removedLocks)
      this.transcriptRepository.event(
        `Removed stale profile lock: ${lockName}`,
      );
    const fakeAudioWav = this.environmentVariableReader.read(
      'MEET_FAKE_AUDIO_WAV',
    );
    const args = [
      '--use-fake-ui-for-media-stream',
      ...(!this.options.voiceAudioDevices || fakeAudioWav
        ? ['--use-fake-device-for-media-stream']
        : []),
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--hide-crash-restore-bubble',
    ];
    if (profileDirectoryName !== null)
      args.push(`--profile-directory=${profileDirectoryName}`);
    const hasLaunchEnvironment =
      Object.keys(this.options.launchEnvironment ?? {}).length > 0;
    if (hasLaunchEnvironment)
      args.push('--window-position=0,0', '--window-size=1280,720');
    if (fakeAudioWav)
      args.push(`--use-file-for-fake-audio-capture=${fakeAudioWav}%noloop`);
    this.context = await chromium.launchPersistentContext(profileDir, {
      headless: !this.options.headful,
      args,
      env: { ...process.env, ...this.options.launchEnvironment } as Record<
        string,
        string
      >,
      ...(hasLaunchEnvironment ? { viewport: null } : {}),
      permissions: ['microphone', 'camera'],
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      locale: 'en-US',
    });
    await this.context.grantPermissions(['microphone', 'camera'], {
      origin: 'https://meet.google.com',
    });
    this.page = await this.context.newPage();
    await this.installBotCamera(this.page);
  };
  applyRecordingLayout = async (): Promise<void> => {
    const page = this.requirePage();
    if (typeof page.setViewportSize === 'function')
      await page.setViewportSize({ width: 1280, height: 720 });
    const script = buildRecordingOverlayScript({
      facilitatorName: this.options.facilitatorName ?? '進行役',
      companyName: this.options.companyName ?? '',
      botImageDataUrl: this.options.botImageDataUrl ?? null,
      overlayIdAttribute: 'recording-overlay',
    });
    await page.evaluate((overlayScript) => {
      new Function(overlayScript)();
    }, script);
  };

  showCaption = async ({
    speakerName,
    text,
  }: Parameters<RecordingScreenPresenter['showCaption']>[0]): Promise<void> => {
    const page = this.requirePage();
    const displayName = this.toRecordingSpeakerName(speakerName);
    await page.evaluate(
      ({ displayName, text }) => {
        const recordingWindow = window as Window & {
          __setRecordingCaption?: (speaker: string, caption: string) => void;
        };
        recordingWindow.__setRecordingCaption?.(displayName, text);
      },
      { displayName, text },
    );
  };

  showActiveSpeaker = async (speakerName: string | null): Promise<void> => {
    const page = this.requirePage();
    const displayName = speakerName
      ? this.toRecordingSpeakerName(speakerName)
      : null;
    await page.evaluate((name) => {
      const recordingWindow = window as Window & {
        __setRecordingActiveSpeaker?: (speaker: string | null) => void;
        __setRecordingSpeaker?: (speaker: string | null) => void;
      };
      (
        recordingWindow.__setRecordingActiveSpeaker ??
        recordingWindow.__setRecordingSpeaker
      )?.(name);
    }, displayName);
  };

  private installAudioRouting = async (page: Page): Promise<void> => {
    await page.exposeFunction(
      'reportMeetAudioTapFailure',
      (message: string): void => {
        this.transcriptRepository.event(`Audio tap setup failed: ${message}`);
      },
    );
    await page.addInitScript((devices) => {
      if (devices && window.top !== window) return;
      const media = navigator.mediaDevices;
      if (devices && media) {
        const capture = media.getUserMedia.bind(media);
        media.getUserMedia = async (constraints) => {
          if (!constraints?.audio) return capture(constraints);
          const state = window as Window & {
            __meetOutgoingAudioTracks?: MediaStreamTrack[];
            __meetOutgoingAudioTapFailures?: string[];
            reportMeetAudioTapFailure?: (message: string) => Promise<void>;
          };
          const input = (await media.enumerateDevices()).find(
            (device) =>
              device.kind === 'audioinput' &&
              device.label === devices.micCaptureSourceName,
          );
          if (!input) {
            const error = new Error('Virtual Meet microphone unavailable');
            state.__meetOutgoingAudioTapFailures ??= [];
            state.__meetOutgoingAudioTapFailures.push(error.message);
            void state.reportMeetAudioTapFailure?.(error.message);
            throw error;
          }
          try {
            const { video, ...audioOnlyConstraints } = constraints;
            const stream = await capture({
              ...audioOnlyConstraints,
              audio: {
                ...(typeof audioOnlyConstraints.audio === 'object'
                  ? audioOnlyConstraints.audio
                  : {}),
                deviceId: { exact: input.deviceId },
              },
            });
            const outgoingAudioTracks = stream.getAudioTracks();
            if (outgoingAudioTracks.length === 0)
              throw new Error('outgoing microphone track unavailable');
            state.__meetOutgoingAudioTracks ??= [];
            state.__meetOutgoingAudioTracks.push(...outgoingAudioTracks);
            if (video) {
              const canvas = document.createElement('canvas');
              canvas.width = 640;
              canvas.height = 480;
              const videoTrack = canvas.captureStream().getVideoTracks()[0];
              stream.addTrack(videoTrack);
              return new MediaStream([...stream.getAudioTracks(), videoTrack]);
            }
            return stream;
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            state.__meetOutgoingAudioTapFailures ??= [];
            state.__meetOutgoingAudioTapFailures.push(message);
            void state.reportMeetAudioTapFailure?.(message);
            throw error;
          }
        };
      }
      const findSpeaker = async (): Promise<MediaDeviceInfo> => {
        if (!devices) throw new Error('Virtual Meet speaker unavailable');
        const output = (await media.enumerateDevices()).find(
          (device) =>
            device.kind === 'audiooutput' &&
            device.label === devices.speakerSinkName,
        );
        if (!output) throw new Error('Virtual Meet speaker unavailable');
        return output;
      };
      if (devices) {
        const assignedMedia = new WeakSet<HTMLMediaElement>();
        const assignMediaSink = async (
          element: HTMLMediaElement,
        ): Promise<void> => {
          if (assignedMedia.has(element)) return;
          assignedMedia.add(element);
          const output = await findSpeaker();
          await element.setSinkId(output.deviceId);
        };
        const originalPlay = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function (): Promise<void> {
          void assignMediaSink(this).catch(() => undefined);
          return originalPlay.call(this);
        };
        document.addEventListener(
          'playing',
          (event) => {
            const element = event.target;
            if (element instanceof HTMLMediaElement)
              void assignMediaSink(element).catch(() => undefined);
          },
          true,
        );
      }
      if (typeof window === 'undefined') return;
      const state = window as Window & {
        __meetWrappedAudioNode?: boolean;
        __meetRemoteAudioTracks?: MediaStreamTrack[];
        __meetAudioTapFailures?: string[];
        __meetOutgoingAudioTracks?: MediaStreamTrack[];
        __meetOutgoingAudioTapFailures?: string[];
        __meetAudioContexts?: AudioContext[];
        reportMeetAudioTapFailure?: (message: string) => Promise<void>;
      };
      if (state.__meetWrappedAudioNode) {
        return;
      }
      const originalConnect = AudioNode.prototype.connect;
      const connectToAudioNode = originalConnect as unknown as {
        call: (
          node: AudioNode,
          destination: AudioNode,
          output?: number,
        ) => AudioNode;
      };
      const assignedContexts = new WeakSet<AudioContext>();
      const tapDestinations = new WeakMap<
        AudioContext,
        MediaStreamAudioDestinationNode
      >();
      const assignContextSink = async (
        audioContext: AudioContext,
      ): Promise<void> => {
        if (assignedContexts.has(audioContext)) return;
        assignedContexts.add(audioContext);
        const output = await findSpeaker();
        await (
          audioContext as AudioContext & {
            setSinkId: (deviceId: string) => Promise<void>;
          }
        ).setSinkId(output.deviceId);
      };
      AudioNode.prototype.connect = function (
        this: AudioNode,
        ...args: unknown[]
      ): unknown {
        const result = originalConnect.apply(this, args as never);
        if (args[0] instanceof AudioDestinationNode) {
          const audioContext = this.context as AudioContext;
          if (
            typeof OfflineAudioContext !== 'undefined' &&
            (audioContext instanceof OfflineAudioContext ||
              Object.getPrototypeOf(audioContext) === OfflineAudioContext)
          ) {
            return result;
          }
          state.__meetAudioContexts ??= [];
          if (!state.__meetAudioContexts.includes(audioContext))
            state.__meetAudioContexts.push(audioContext);
          if (devices)
            void assignContextSink(this.context as AudioContext).catch(
              () => undefined,
            );
          try {
            if (typeof audioContext.createMediaStreamDestination !== 'function')
              throw new Error('createMediaStreamDestination');
            let tapDestination = tapDestinations.get(audioContext);
            if (!tapDestination) {
              tapDestination = audioContext.createMediaStreamDestination();
            }
            if (args.length > 1)
              connectToAudioNode.call(this, tapDestination, args[1] as number);
            else connectToAudioNode.call(this, tapDestination);
            if (!tapDestinations.has(audioContext)) {
              tapDestinations.set(audioContext, tapDestination);
              state.__meetRemoteAudioTracks ??= [];
              state.__meetRemoteAudioTracks.push(
                tapDestination.stream.getAudioTracks()[0],
              );
            }
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            state.__meetAudioTapFailures ??= [];
            state.__meetAudioTapFailures.push(message);
            void state.reportMeetAudioTapFailure?.(message);
          }
        }
        return result;
      } as typeof AudioNode.prototype.connect;
      state.__meetWrappedAudioNode = true;
    }, this.options.voiceAudioDevices ?? null);
  };

  private installBotCamera = async (page: Page): Promise<void> => {
    if (
      this.options.botImageDataUrl === null ||
      this.options.botImageDataUrl === undefined
    )
      return;
    await page.addInitScript(
      buildBotCameraScript({ botImageDataUrl: this.options.botImageDataUrl }),
    );
  };

  private waitForSignInDestination = async (page: Page): Promise<URL> => {
    let previousUrl = page.url();
    let unchangedMs = 0;
    for (let waitedMs = 0; waitedMs < SIGN_IN_REDIRECT_LIMIT_MS;) {
      await page.waitForTimeout(SIGN_IN_POLL_MS);
      waitedMs += SIGN_IN_POLL_MS;
      const currentUrl = page.url();
      unchangedMs =
        currentUrl === previousUrl ? unchangedMs + SIGN_IN_POLL_MS : 0;
      previousUrl = currentUrl;
      const { hostname, pathname } = new URL(currentUrl);
      const decided =
        hostname === 'myaccount.google.com' ||
        pathname.startsWith('/account/about');
      const signInForm =
        hostname === 'accounts.google.com' &&
        SIGN_IN_FORM_PATH_PREFIXES.some((prefix) =>
          pathname.startsWith(prefix),
        );
      if (
        unchangedMs >=
        (decided
          ? SIGN_IN_DESTINATION_SETTLE_MS
          : signInForm
            ? SIGN_IN_FORM_SETTLE_MS
            : SIGN_IN_PAGE_SETTLE_MS)
      )
        break;
    }
    return new URL(previousUrl);
  };

  signInIfNeeded = async (
    credential: GoogleCredential,
  ): Promise<MeetSignInResult> => {
    const page = this.requirePage();
    await page.goto('https://myaccount.google.com/', {
      waitUntil: 'commit',
      timeout: 60000,
    });
    const destinationUrl = await this.waitForSignInDestination(page);
    if (destinationUrl.hostname === 'myaccount.google.com') {
      this.transcriptRepository.event(
        'Google session already active; skipping sign-in.',
      );
      return 'already-signed-in';
    }
    if (this.options.chromeCdpEndpoint) {
      this.transcriptRepository.event(
        'Google account is not signed in on the attached Chrome session.',
      );
      return 'not-signed-in';
    }
    await page.goto(
      'https://accounts.google.com/v3/signin/identifier?flowName=GlifWebSignIn&flowEntry=ServiceLogin',
      { waitUntil: 'commit', timeout: 60000 },
    );
    const emailInput = page
      .locator(
        'input[type="email"], input[name="identifier"], input[autocomplete="username"], input[autocomplete="email"]',
      )
      .first();
    let emailVisible = false;
    for (let waitedMs = 0; waitedMs <= 60000; waitedMs += 500) {
      if (new URL(page.url()).hostname === 'myaccount.google.com') {
        this.transcriptRepository.event(
          'Google session already active; skipping sign-in.',
        );
        return 'already-signed-in';
      }
      if (await emailInput.isVisible()) {
        emailVisible = true;
        break;
      }
      if (waitedMs === 60000) break;
      await page.waitForTimeout(500);
    }
    try {
      if (!emailVisible) throw new Error('Email input did not become visible');
      await emailInput.fill(credential.email);
      await page
        .locator(
          '#identifierNext, button:has-text("Next"), button:has-text("次へ")',
        )
        .first()
        .click();
    } catch (error) {
      if (new URL(page.url()).hostname === 'myaccount.google.com') {
        this.transcriptRepository.event(
          'Google session already active; skipping sign-in.',
        );
        return 'already-signed-in';
      }
      throw new Error(
        `Email input failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    if (credential.password) {
      const passwordInput = page.locator('input[type="password"]').first();
      try {
        await passwordInput.waitFor({ state: 'visible', timeout: 15000 });
        await passwordInput.fill(credential.password);
        await page
          .locator(
            '#passwordNext, button:has-text("Next"), button:has-text("次へ")',
          )
          .first()
          .click();
      } catch {
        this.transcriptRepository.event(
          'Password input not shown; possibly already authenticated.',
        );
      }
    }

    if (credential.totpSecret) {
      const totpInput = page
        .locator(
          'input[name="totpPin"], input[type="tel"], input[autocomplete="one-time-code"]',
        )
        .first();
      try {
        await totpInput.waitFor({ state: 'visible', timeout: 8000 });
        await totpInput.fill(
          this.totpGenerator.generate(credential.totpSecret),
        );
        await page
          .locator(
            '#totpNext, button:has-text("Next"), button:has-text("次へ")',
          )
          .first()
          .click();
      } catch {
        if (/challenge\/(?:dp|selection)/i.test(page.url())) {
          await this.completeAuthenticatorChallenge(
            totpInput,
            credential.totpSecret,
          );
        }
        this.transcriptRepository.event(
          'No 2-step verification prompt shown; continuing.',
        );
      }
    }

    await page.waitForTimeout(5000);
    const url = page.url();
    if (
      /challenge|signin\/v2\/challenge|rejected|deniedsigninrejected|unusual.*activity|v3\/signin.*challenge|verify.*identity/i.test(
        url,
      )
    ) {
      this.transcriptRepository.event(
        `Google presented a sign-in challenge at ${url}.`,
      );
      return 'challenge-blocked';
    }
    return 'signed-in';
  };

  gotoPreJoin = async (meetUrl: string): Promise<void> => {
    const page = this.requirePage();
    this.transcriptRepository.event(`Navigating to Meet URL: ${meetUrl}`);
    await page.goto(meetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    await page.waitForTimeout(5000);
    await this.screenshot('01-prejoin-initial');
  };

  disableMicAndCamera = async (): Promise<void> => {
    if (this.environmentVariableReader.read('MEET_SKIP_MIC_MUTE') === '1') {
      this.transcriptRepository.event(
        'Microphone mute skipped (MEET_SKIP_MIC_MUTE=1).',
      );
    } else {
      const mic = await this.clickFirstByText(TURN_OFF_MIC_LABELS, 6000);
      this.transcriptRepository.event(
        mic
          ? 'Microphone turned off.'
          : 'Microphone toggle not found (may already be off).',
      );
    }
    await this.disableCamera();
  };

  disableCamera = async (): Promise<void> => {
    if (
      this.options.botImageDataUrl !== null &&
      this.options.botImageDataUrl !== undefined
    ) {
      const camera = await this.clickFirstByText(TURN_ON_CAM_LABELS, 4000);
      this.transcriptRepository.event(
        camera
          ? 'Camera turned on.'
          : 'Camera on control not found (may already be on).',
      );
    } else {
      const camera = await this.clickFirstByText(TURN_OFF_CAM_LABELS, 4000);
      this.transcriptRepository.event(
        camera
          ? 'Camera turned off.'
          : 'Camera toggle not found (may already be off).',
      );
    }
    await this.screenshot('02-prejoin-ready');
  };

  detectJoinControls = async (): Promise<MeetControlsState> => {
    const page = this.requirePage();
    await this.clickFirstByText(DISMISS_LABELS, 1500);
    const snapshot = await page.evaluate(
      ({ existingDeviceLabels, loneJoinLabels }) => {
        const labelText = (element: Element): string =>
          `${element.getAttribute('aria-label') ?? ''} ${
            (element as HTMLElement).innerText ?? ''
          }`;
        const elements = Array.from(
          document.querySelectorAll(
            'button, [role="button"], [role="menuitem"], li, span',
          ),
        );
        const hasAny = (labels: string[]): boolean =>
          elements.some((element) => {
            const text = labelText(element);
            return labels.some((label) => text.includes(label));
          });
        return {
          existingDeviceJoinAvailable: hasAny(existingDeviceLabels),
          loneJoinAvailable: hasAny(loneJoinLabels),
          buttonLabels: Array.from(
            document.querySelectorAll('button, [role="button"]'),
          ).map((element) => (element as HTMLElement).innerText ?? ''),
          bodyText: document.body.innerText ?? '',
        };
      },
      {
        existingDeviceLabels: EXISTING_DEVICE_LABELS,
        loneJoinLabels: LONE_JOIN_LABELS,
      },
    );
    return {
      existingDeviceJoinAvailable: snapshot.existingDeviceJoinAvailable,
      loneJoinAvailable: snapshot.loneJoinAvailable,
      plainJoinAvailable: snapshot.buttonLabels.some(isPlainJoinButtonLabel),
      askToJoinAvailable: snapshot.buttonLabels.some(isAskToJoinButtonLabel),
      otherParticipantCount: parseOtherParticipantCountFromPreJoinText(
        snapshot.bodyText,
      ),
    };
  };

  private resumeRemoteAudio = async (): Promise<void> => {
    if (!this.options.voiceAudioDevices) return;
    const speakerSinkName = this.options.voiceAudioDevices.speakerSinkName;
    await this.requirePage().mouse.click(5, 500);
    const result = await this.requirePage().evaluate(
      async (speakerLabel: string) => {
        const w = window as Window & { __meetAudioContexts?: AudioContext[] };
        const speaker = (await navigator.mediaDevices.enumerateDevices()).find(
          (device) =>
            device.kind === 'audiooutput' && device.label === speakerLabel,
        );
        const contexts = w.__meetAudioContexts ?? [];
        let sinkAssigned = 0;
        let resumed = 0;
        for (const context of contexts) {
          if (speaker) {
            await (
              context as AudioContext & {
                setSinkId: (deviceId: string) => Promise<void>;
              }
            )
              .setSinkId(speaker.deviceId)
              .then(() => (sinkAssigned += 1))
              .catch(() => undefined);
          }
          if (context.state !== 'running') {
            await context.resume().catch(() => undefined);
          }
          if (context.state === 'running') resumed += 1;
        }
        return {
          speakerFound: speaker !== undefined,
          total: contexts.length,
          sinkAssigned,
          running: resumed,
        };
      },
      speakerSinkName,
    );
    this.transcriptRepository.event(
      `Remote audio routing: speaker=${result.speakerFound ? speakerSinkName : 'not found'}; contexts=${result.total}; sink assigned=${result.sinkAssigned}; running=${result.running}.`,
    );
  };

  joinViaExistingDevice = async (): Promise<void> => {
    await this.prepareVoiceJoin();
    const clicked = await this.clickJoinLabels(EXISTING_DEVICE_LABELS);
    this.transcriptRepository.event(
      clicked
        ? `Join requested via "${clicked}" (existing-device).`
        : 'Existing-device join control could not be clicked.',
    );
    await this.screenshot('03-join-requested');
  };

  joinViaLone = async (): Promise<void> => {
    await this.prepareVoiceJoin();
    const clicked = await this.clickJoinLabels(LONE_JOIN_LABELS);
    this.transcriptRepository.event(
      clicked
        ? `Join requested via "${clicked}" (lone).`
        : 'Lone join control could not be clicked.',
    );
    await this.screenshot('03-join-requested');
  };

  joinViaPlainButton = async (): Promise<void> => {
    await this.prepareVoiceJoin();
    const page = this.requirePage();
    const buttons = page.locator('button, [role="button"]');
    const labels = await buttons.evaluateAll((elements) =>
      elements.map((element) => (element as HTMLElement).innerText ?? ''),
    );
    const index = labels.findIndex(isPlainJoinButtonLabel);
    if (index < 0) {
      this.transcriptRepository.event('Plain join button could not be found.');
    } else {
      await buttons.nth(index).click({ timeout: 5000 });
      await page.waitForTimeout(2000);
      this.transcriptRepository.event(
        `Join requested via "${labels[index].trim()}" (plain).`,
      );
    }
    await this.screenshot('03-join-requested');
  };

  joinViaAskToJoin = async (): Promise<void> => {
    await this.prepareVoiceJoin();
    const page = this.requirePage();
    const buttons = page.locator('button, [role="button"]');
    const labels = await buttons.evaluateAll((elements) =>
      elements.map((element) => (element as HTMLElement).innerText ?? ''),
    );
    const index = labels.findIndex(isAskToJoinButtonLabel);
    if (index < 0) {
      this.transcriptRepository.event('Ask-to-join button could not be found.');
    } else {
      await buttons.nth(index).click({ timeout: 5000 });
      await page.waitForTimeout(2000);
      this.transcriptRepository.event(
        `Join requested via "${labels[index].trim()}" (ask to join; waiting for the host to admit).`,
      );
    }
    await this.screenshot('03-join-requested');
  };

  waitForAdmission = async (timeoutMs: number): Promise<boolean> => {
    const page = this.requirePage();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const admissionControlsVisible = await Promise.all(
        ADMISSION_SELECTORS.map((selector) =>
          page
            .locator(selector)
            .first()
            .isVisible()
            .catch(() => false),
        ),
      );
      const leaveCallVisible =
        admissionControlsVisible[0] || admissionControlsVisible[1];
      const meetingDetailsVisible =
        admissionControlsVisible[2] || admissionControlsVisible[3];
      if (leaveCallVisible && meetingDetailsVisible) {
        this.transcriptRepository.event('Admitted into the meeting.');
        if (this.options.voiceAudioDevices) await this.resumeRemoteAudio();
        await this.screenshot('04-admitted');
        return true;
      }
      await page.waitForTimeout(3000);
    }
    this.transcriptRepository.event(
      'Not admitted before timeout (host approval pending or denied).',
    );
    await this.screenshot('04-admission-timeout');
    return false;
  };

  postChatMessage = async (
    text: string,
  ): Promise<'posted' | 'not-confirmed'> => {
    const page = this.requirePage();
    const chatFrame = page.frameLocator(
      'iframe[src^="https://chat.google.com/"]',
    );
    const box = chatFrame
      .locator('[role="textbox"][contenteditable="true"]')
      .first();
    const textarea = page
      .locator(
        'textarea[aria-label*="メッセージを送信"], textarea[aria-label*="Send a message" i]',
      )
      .first();
    const button = page
      .locator(
        'button[aria-label*="Chat with everyone" i], button[aria-label*="全員とチャット"]',
      )
      .first();
    let opened = false;
    const hasVisibleBox = async (): Promise<boolean> =>
      (await box.isVisible().catch(() => false)) ||
      (await textarea.isVisible().catch(() => false));
    if (!(await hasVisibleBox())) {
      const expanded = await button.getAttribute('aria-expanded', {
        timeout: 5000,
      });
      if (expanded !== 'true') {
        await button.click({ timeout: 5000 });
        opened = true;
      }
    }
    try {
      const inputDeadline = Date.now() + 5000;
      let input: typeof box | typeof textarea | null = null;
      let inputIsTextarea = false;
      while (Date.now() < inputDeadline) {
        if (await textarea.isVisible().catch(() => false)) {
          input = textarea;
          inputIsTextarea = true;
          break;
        }
        if (await box.isVisible().catch(() => false)) {
          input = box;
          break;
        }
        await page.waitForTimeout(100);
      }
      if (!input) {
        const [buttonLabel, expanded, contenteditableCount, textareaCount] =
          await Promise.all([
            button.getAttribute('aria-label').catch(() => null),
            button.getAttribute('aria-expanded').catch(() => null),
            this.countVisibleLocators(
              page,
              '[role="textbox"][contenteditable="true"]',
            ),
            this.countVisibleLocators(
              page,
              'textarea[aria-label*="メッセージを送信"], textarea[aria-label*="Send a message" i]',
            ),
          ]);
        throw new Error(
          `Chat input did not appear. Frames: ${page
            .frames()
            .map((frame) => frame.url())
            .join(', ')}; Chat button aria-label: ${
            buttonLabel ?? 'Chat with everyone / 全員とチャット'
          }; aria-expanded: ${expanded ?? 'unknown'}; visible contenteditable textboxes: ${contenteditableCount}; visible textareas: ${textareaCount}`,
        );
      }
      await input.fill(text);
      const inputValue = inputIsTextarea
        ? await textarea.inputValue()
        : await box.innerText();
      if (inputValue.trim() !== text) {
        throw new Error('Chat message value did not match the requested text');
      }
      await input.press('Enter');
      const messages = page.locator('body *');
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const postedInMainPage = await messages
          .evaluateAll(
            (elements, sentText) =>
              elements.some((element) => {
                if (element.tagName.toLowerCase() === 'textarea') return false;
                if (element.getAttribute('role') === 'textbox') return false;
                return element.textContent?.trim() === sentText;
              }),
            text,
          )
          .catch(() => false);
        const postedInChatFrame = await chatFrame
          .locator('*')
          .evaluateAll(
            (elements, sentText) =>
              elements.some((element) => {
                if (element.tagName.toLowerCase() === 'textarea') return false;
                if (element.getAttribute('role') === 'textbox') return false;
                return element.textContent?.trim() === sentText;
              }),
            text,
          )
          .catch(() => false);
        if (postedInMainPage || postedInChatFrame) return 'posted';
        await page.waitForTimeout(250);
      }
      return 'not-confirmed';
    } finally {
      if (opened) {
        await button.click().catch(() => undefined);
      }
    }
  };

  enableJapaneseCaptions = async (): Promise<void> => {
    const page = this.requirePage();
    if (await this.captionRegionPresent()) {
      return;
    }
    const clicked = await this.clickFirstPresentByText(
      CAPTION_TOGGLE_LABELS,
      5000,
    );
    if (clicked !== null && (await this.waitForCaptionRegion(1500))) {
      this.transcriptRepository.event(`Captions enabled via "${clicked}".`);
      return;
    }
    if (!(await this.captionRegionPresent())) {
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.keyboard.press('c').catch(() => undefined);
    }
    this.transcriptRepository.event(
      (await this.waitForCaptionRegion(1500))
        ? 'Captions enabled via keyboard shortcut "c".'
        : 'Captions region not found after toggling.',
    );
  };

  observeCaptions = async (
    onLine: (line: TranscriptLine) => void,
  ): Promise<void> => {
    this.requirePage();
    this.captionTracker = new CaptionRowTracker(900);
    this.captionOnLine = onLine;
    this.captionExtractionFailureCount = 0;
    this.captionExtractionStopped = false;
    this.captionTimer = setInterval(() => {
      void this.processCaptionRows();
    }, 400);
  };

  readUnfinalizedCaptionRows = async (
    changedSinceMs: number,
  ): Promise<CaptionRow[]> => {
    if (!this.page || !this.captionTracker || this.captionExtractionStopped)
      return [];
    try {
      const rows = await this.page.evaluate(extractCaptionRows);
      this.deliverFinalizedCaptionRows(rows, Date.now());
      return this.captionTracker.unfinalizedRows(changedSinceMs);
    } catch {
      return [];
    }
  };

  isStillInCall = async (): Promise<boolean> => {
    if (!this.page) {
      return false;
    }
    try {
      return await this.page.locator(IN_CALL_SELECTOR).first().isVisible();
    } catch {
      return false;
    }
  };

  countOtherParticipants = async (): Promise<number | null> => {
    if (!this.page || !(await this.isStillInCall())) {
      return null;
    }
    try {
      const texts = await this.page
        .locator('button, [role="button"]')
        .evaluateAll((elements) =>
          elements.map((element) => (element as HTMLElement).innerText ?? ''),
        );
      return parseOtherParticipantCountFromBadgeTexts(texts);
    } catch {
      return null;
    }
  };

  listOtherParticipantNames = async (): Promise<string[]> => {
    try {
      const page = this.requirePage();
      return await page.evaluate(() => {
        const tiles = Array.from(
          document.querySelectorAll('[data-participant-id]'),
        );
        const names: string[] = [];
        const botTileIds = new Set(
          tiles
            .filter((tile) =>
              /背景とエフェクト|background and effects/i.test(
                `${tile.querySelector('[aria-label]')?.getAttribute('aria-label') ?? ''} ${tile.querySelector('[aria-label]')?.textContent ?? ''}`,
              ),
            )
            .map((tile) => tile.getAttribute('data-participant-id')),
        );
        for (const tile of tiles) {
          if (botTileIds.has(tile.getAttribute('data-participant-id')))
            continue;
          const name =
            tile.querySelector('.notranslate')?.textContent?.trim() ?? '';
          if (name && !names.includes(name)) names.push(name);
        }
        return names;
      });
    } catch (error) {
      this.transcriptRepository.event(
        `Participant name DOM read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  };

  listActiveSpeakerNames = async (): Promise<string[]> => {
    try {
      const page = this.requirePage();
      return await page.evaluate(() => {
        const tiles = Array.from(
          document.querySelectorAll('[data-participant-id]'),
        );
        const names: string[] = [];
        const botTileIds = new Set(
          tiles
            .filter((tile) =>
              /背景とエフェクト|background and effects/i.test(
                `${tile.querySelector('[aria-label]')?.getAttribute('aria-label') ?? ''} ${tile.querySelector('[aria-label]')?.textContent ?? ''}`,
              ),
            )
            .map((tile) => tile.getAttribute('data-participant-id')),
        );
        for (const tile of tiles) {
          if (botTileIds.has(tile.getAttribute('data-participant-id')))
            continue;
          const attributes = Array.from(tile.attributes)
            .map((attribute) => `${attribute.name}=${attribute.value}`)
            .join(' ');
          const isSpeaking =
            /(?:speaking|is-speaking|話しています|発言中)/i.test(attributes) ||
            tile.className.toString().match(/speaking|active-speaker/i) !==
              null;
          if (!isSpeaking) continue;
          const name =
            tile.querySelector('.notranslate')?.textContent?.trim() ?? '';
          if (name && !names.includes(name)) names.push(name);
        }
        return names;
      });
    } catch (error) {
      this.transcriptRepository.event(
        `Active speaker DOM read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  };

  close = async (): Promise<void> => {
    if (this.captionTimer) {
      clearInterval(this.captionTimer);
      this.captionTimer = null;
    }
    if (this.captionExtractionFailureCount === 0) {
      await this.processCaptionRows(true);
    }
    this.captionTracker = null;
    this.captionOnLine = null;
    if (this.page) {
      await this.page.close().catch(() => undefined);
      this.page = null;
    }
    if (!this.connectedOverCdp && this.context) {
      await this.context.close().catch(() => undefined);
    }
    if (!this.connectedOverCdp) this.browser = null;
    this.context = null;
    this.connectedOverCdp = false;
  };

  private captionRegionPresent = async (): Promise<boolean> => {
    const page = this.requirePage();
    return page
      .locator(CAPTION_REGION_SELECTOR)
      .first()
      .count()
      .then((count) => count > 0)
      .catch(() => false);
  };

  setCaptionLanguageJapanese = async (): Promise<void> => {
    const page = this.requirePage();
    try {
      await this.clickFirstPresentByText(CAPTION_SETTINGS_LABELS, 5000);
      await this.pollUntilTrue(
        () =>
          page.evaluate(() => {
            const combobox = document.querySelector(
              '[role="combobox"][aria-label="会議の言語"], [role="combobox"][aria-label="Meeting language"]',
            );
            if (!combobox) {
              return false;
            }
            (combobox as HTMLElement).click();
            return true;
          }),
        1000,
      );
      await page.evaluate(() => {
        const options = Array.from(
          document.querySelectorAll('[role="option"]'),
        );
        const japanese = options.find((option) =>
          `${option.getAttribute('aria-label') ?? ''} ${
            (option as HTMLElement).innerText ?? ''
          }`.match(/日本語|Japanese/),
        );
        if (japanese) {
          (japanese as HTMLElement).click();
        }
      });
      let picked = false;
      const selectionDeadline = Date.now() + 3000;
      while (Date.now() < selectionDeadline) {
        picked = await page.evaluate(() => {
          const japanese = Array.from(
            document.querySelectorAll('[role="option"]'),
          ).find((option) =>
            `${option.getAttribute('aria-label') ?? ''} ${
              (option as HTMLElement).innerText ?? ''
            }`.match(/日本語|Japanese/),
          );
          return (
            japanese?.getAttribute('aria-selected') === 'true' ||
            japanese?.getAttribute('aria-checked') === 'true'
          );
        });
        if (picked) {
          break;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      this.transcriptRepository.event(
        picked
          ? 'Caption language set to 日本語.'
          : 'Japanese caption option was not selected.',
      );
      await page.keyboard.press('Escape').catch(() => undefined);
    } catch (error) {
      this.transcriptRepository.event(
        `Could not set caption language to Japanese: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  private processCaptionRows = async (flush = false): Promise<void> => {
    if (
      !this.page ||
      !this.captionTracker ||
      !this.captionOnLine ||
      this.captionExtractionStopped
    ) {
      return;
    }
    let rows: { speaker: string | null; text: string }[];
    try {
      rows = await this.page.evaluate(extractCaptionRows);
    } catch (error) {
      this.captionExtractionFailureCount += 1;
      this.transcriptRepository.event(
        `Caption extraction failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (this.captionExtractionFailureCount === 3) {
        this.transcriptRepository.event(
          'Caption extraction stopped after 3 consecutive failures.',
        );
        this.captionExtractionStopped = true;
      }
      return;
    }
    this.captionExtractionFailureCount = 0;
    this.deliverFinalizedCaptionRows(
      rows,
      Date.now() + (flush ? this.captionTracker.stableMs : 0),
    );
  };

  private deliverFinalizedCaptionRows = (
    rows: CaptionRow[],
    nowMs: number,
  ): void => {
    for (const row of this.captionTracker?.observe(rows, nowMs) ?? []) {
      this.captionOnLine?.({
        timestamp: new Date().toISOString(),
        speaker: row.speaker,
        text: row.text,
      });
    }
  };

  private clickJoinLabels = async (
    labels: string[],
  ): Promise<string | null> => {
    const page = this.requirePage();
    const clicked = await this.clickFirstByText(labels, 5000);
    if (clicked) {
      return clicked;
    }
    const domClicked = await page.evaluate((candidates) => {
      const elements = Array.from(
        document.querySelectorAll(
          'button, [role="button"], [role="menuitem"], li, span',
        ),
      );
      for (const label of candidates) {
        const target = elements.find((element) =>
          `${element.getAttribute('aria-label') ?? ''} ${
            (element as HTMLElement).innerText ?? ''
          }`.includes(label),
        );
        if (target) {
          (target as HTMLElement).click();
          return label;
        }
      }
      return null;
    }, labels);
    if (domClicked) {
      await page.waitForTimeout(2000);
    }
    return domClicked;
  };

  private prepareVoiceJoin = async (): Promise<void> => {
    if (!this.options.voiceAudioDevices) return;
    await this.context?.grantPermissions(['microphone'], {
      origin: 'https://meet.google.com',
    });
    await this.clickFirstByText(['マイクの使用', 'Use microphone'], 1000);
    await this.clickFirstByText(['マイクをオン', 'Turn on microphone'], 1000);
  };

  private completeAuthenticatorChallenge = async (
    totpInput: ReturnType<Page['locator']>,
    totpSecret: string,
  ): Promise<boolean> => {
    let authenticatorOption = await this.clickFirstByText(
      AUTHENTICATOR_OPTION_LABELS,
      8000,
    );
    if (
      !authenticatorOption &&
      /challenge\/dp/i.test(this.requirePage().url())
    ) {
      const tryAnotherWay = await this.clickFirstByText(
        TRY_ANOTHER_WAY_LABELS,
        8000,
      );
      if (!tryAnotherWay) {
        return false;
      }
      for (const label of TRY_ANOTHER_WAY_LABELS) {
        if (label !== tryAnotherWay) {
          await this.clickFirstByText([label], 100);
        }
      }
      authenticatorOption = await this.clickFirstByText(
        AUTHENTICATOR_OPTION_LABELS,
        8000,
      );
      if (!authenticatorOption) {
        return false;
      }
      for (const label of AUTHENTICATOR_OPTION_LABELS) {
        if (label !== authenticatorOption) {
          await this.clickFirstByText([label], 100);
        }
      }
    }
    try {
      await totpInput.waitFor({ state: 'visible', timeout: 8000 });
      await totpInput.fill(this.totpGenerator.generate(totpSecret));
      await this.requirePage()
        .locator('#totpNext, button:has-text("Next"), button:has-text("次へ")')
        .first()
        .click();
      return true;
    } catch {
      this.transcriptRepository.event(
        'No authenticator verification prompt shown; continuing.',
      );
      return false;
    }
  };

  private waitForCaptionRegion = (timeoutMs: number): Promise<boolean> =>
    this.pollUntilTrue(this.captionRegionPresent, timeoutMs);

  private pollUntilTrue = async (
    check: () => Promise<boolean>,
    timeoutMs: number,
  ): Promise<boolean> => {
    const deadlineMs = Date.now() + timeoutMs;
    for (;;) {
      if (await check()) {
        return true;
      }
      if (Date.now() >= deadlineMs) {
        return false;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  };

  private clickFirstPresentByText = async (
    labels: string[],
    timeout: number,
  ): Promise<string | null> => {
    const page = this.requirePage();
    for (const label of labels) {
      const locator = page
        .locator(
          `button:has-text("${label}"), [role="button"]:has-text("${label}"), [aria-label*="${label}"]`,
        )
        .first();
      try {
        if (!(await locator.isVisible())) {
          continue;
        }
        await locator.click({ timeout });
        return label;
      } catch {
        continue;
      }
    }
    return null;
  };

  private clickFirstByText = async (
    labels: string[],
    timeout: number,
  ): Promise<string | null> => {
    const page = this.requirePage();
    for (const label of labels) {
      const locator = page
        .locator(
          `button:has-text("${label}"), [role="button"]:has-text("${label}"), [aria-label*="${label}"]`,
        )
        .first();
      try {
        await locator.waitFor({ state: 'visible', timeout });
        await locator.click({ timeout });
        return label;
      } catch {
        continue;
      }
    }
    return null;
  };

  private screenshot = async (name: string): Promise<void> => {
    const directory = this.options.screenshotDir;
    if (!this.page || directory === null) {
      return;
    }
    try {
      ensureOwnerOnlyDirectory(directory);
    } catch {
      return;
    }
    const path = join(directory, `${name}.png`);
    await this.page
      .screenshot({
        path,
        fullPage: false,
      })
      .then(() => chmodSync(path, OWNER_ONLY_FILE_MODE))
      .catch(() => undefined);
  };

  private toRecordingSpeakerName = (speakerName: string): string =>
    speakerName === 'あなた' || speakerName === 'You'
      ? (this.options.facilitatorName ?? '進行役')
      : speakerName;

  private looksSignedIn = (url: string): boolean =>
    /myaccount\.google\.com|accounts\.google\.com\/SignOutOptions/.test(url);

  private requirePage = (): Page => {
    if (!this.page) {
      throw new Error(
        'Meet session page is not initialized; call launch() first.',
      );
    }
    return this.page;
  };

  private countVisibleLocators = async (
    page: Page,
    selector: string,
  ): Promise<number> => {
    try {
      const locator = page.locator(selector);
      const count = await locator.count();
      let visibleCount = 0;
      for (let index = 0; index < count; index += 1) {
        if (await locator.nth(index).isVisible()) {
          visibleCount += 1;
        }
      }
      return visibleCount;
    } catch {
      return 0;
    }
  };
}
