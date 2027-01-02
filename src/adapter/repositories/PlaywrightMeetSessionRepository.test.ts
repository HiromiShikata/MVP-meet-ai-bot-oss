import { chromium, Page } from 'playwright';
import { GoogleCredential } from '../../domain/entities/GoogleCredential';
import { EnvironmentVariableReader } from '../../domain/usecases/adapter-interfaces/EnvironmentVariableReader';
import { TotpGenerator } from '../../domain/usecases/adapter-interfaces/TotpGenerator';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';
import { PlaywrightMeetSessionRepository } from './PlaywrightMeetSessionRepository';

type FakePageState = {
  url: string;
  emailFilled: string | null;
  passwordFilled: string | null;
  totpFilled: string | null;
  clickedLabels: string[];
  passwordSubmitted: boolean;
  tryAnotherWaySelected: boolean;
  authenticatorSelected: boolean;
  passwordSubmitUrl?: string;
  tryAnotherWayVisible?: boolean;
  authenticatorVisible?: boolean;
  totpVisible?: boolean;
  totpFillError?: boolean;
  emailFillError?: boolean;
  emailFillErrorLeavesSignedIn?: boolean;
  emailFillFailed?: boolean;
  postEmailFailureUrlReads?: number;
  captionRows?: { speaker: string | null; text: string }[];
  participantNames?: string[];
  activeSpeakerNames?: string[];
  participantEvaluationCalls?: number;
  captionEvaluationError?: Error;
  captionEvaluationErrors?: Array<Error | null>;
  captionEvaluationCalls?: number;
  captionSettingsVisible?: boolean;
  captionRegionVisible?: boolean;
  captionSelected?: boolean;
  captionOptionClickedAt?: number;
  captionSelectionCheckedAt?: number;
  voiceAudioConsentVisible?: boolean;
  voiceTurnOnMicrophoneVisible?: boolean;
  voiceAudioConsentLabel?: string;
  voiceTurnOnMicrophoneLabel?: string;
  voiceClicks?: string[];
  joinButtonLabels?: readonly string[];
  waitForTimeoutCalls?: number[];
  emailVisible?: boolean;
  slowRedirectAfterMs?: number;
  gotoResultUrl?: string;
  waitedForTimeoutMs?: number;
  gotoOptions?: unknown;
  closeCalls?: number;
  participantDom?: ParticipantDom;
};

type ParticipantDomNode = {
  getAttribute: (name: string) => string | null;
  querySelector: (selector: string) => ParticipantDomNode | null;
  querySelectorAll: (selector: string) => ParticipantDomNode[];
  attributes: Array<{ name: string; value: string }>;
  className: string;
  textContent: string;
};

type ParticipantDom = {
  querySelectorAll: (selector: string) => ParticipantDomNode[];
};

class FakeLocator {
  constructor(
    private readonly state: FakePageState,
    private readonly selector: string,
  ) {}

  first = (): FakeLocator => this;

  count = async (): Promise<number> => (this.isVisible() ? 1 : 0);

  waitFor = async (): Promise<void> => {
    if (!this.isVisible()) {
      throw new Error(`Not visible: ${this.selector}`);
    }
  };

  click = async (): Promise<void> => {
    if (!this.isVisible()) {
      throw new Error(`Not visible: ${this.selector}`);
    }
    if (this.selector.includes('identifierNext')) {
      this.state.clickedLabels.push('Next');
    } else if (this.selector.includes('passwordNext')) {
      this.state.clickedLabels.push('Next');
      this.state.passwordSubmitted = true;
      this.state.url =
        this.state.passwordSubmitUrl ??
        'https://accounts.google.com/v3/signin/challenge/dp';
    } else if (this.selector.includes('Try another way')) {
      this.state.clickedLabels.push('Try another way');
      this.state.tryAnotherWaySelected = true;
    } else if (this.selector.includes('別の方法を試す')) {
      this.state.clickedLabels.push('別の方法を試す');
      this.state.tryAnotherWaySelected = true;
    } else if (this.selector.includes('Get a verification code')) {
      this.state.clickedLabels.push('Get a verification code');
      this.state.authenticatorSelected = true;
    } else if (this.selector.includes('Google 認証システム')) {
      this.state.clickedLabels.push('Google 認証システム');
      this.state.authenticatorSelected = true;
    } else if (this.selector.includes('totpNext')) {
      this.state.clickedLabels.push('Next');
      this.state.url = 'https://myaccount.google.com/';
    } else if (this.selector.includes('Caption settings')) {
      this.state.clickedLabels.push('Caption settings');
    } else if (this.selector.includes('マイクの使用')) {
      this.state.voiceClicks?.push('マイクの使用');
    } else if (this.selector.includes('Use microphone')) {
      this.state.voiceClicks?.push('Use microphone');
    } else if (this.selector.includes('マイクをオン')) {
      this.state.voiceClicks?.push('マイクをオン');
    } else if (this.selector.includes('Turn on microphone')) {
      this.state.voiceClicks?.push('Turn on microphone');
    } else if (this.selector.includes('join-button-')) {
      const index = Number(this.selector.split('join-button-')[1]);
      this.state.voiceClicks?.push(this.state.joinButtonLabels?.[index] ?? '');
    } else if (this.selector.includes('このデバイスでも参加')) {
      this.state.voiceClicks?.push('このデバイスでも参加');
    } else if (this.selector.includes('今すぐ参加')) {
      this.state.voiceClicks?.push('今すぐ参加');
    } else if (this.selector.includes('参加をリクエスト')) {
      this.state.voiceClicks?.push('参加をリクエスト');
    }
  };

  evaluateAll = async <Result>(
    callback: (elements: Array<{ innerText: string }>) => Result,
  ): Promise<Result> => {
    if (this.state.participantDom !== undefined) {
      return callback(
        this.state.participantDom.querySelectorAll(
          this.selector,
        ) as unknown as Array<{
          innerText: string;
        }>,
      );
    }
    let names = this.state.joinButtonLabels ?? [];
    if (
      this.state.participantNames !== undefined &&
      !this.selector.includes('join-button')
    ) {
      const callNumber = this.state.participantEvaluationCalls ?? 0;
      this.state.participantEvaluationCalls = callNumber + 1;
      names =
        callNumber === 0
          ? this.state.participantNames
          : (this.state.activeSpeakerNames ?? []);
    }
    return callback(names.map((innerText) => ({ innerText })));
  };

  nth = (index: number): FakeLocator =>
    new FakeLocator(this.state, `join-button-${index}`);

  fill = async (value: string): Promise<void> => {
    if (!this.selector.includes('password') && this.state.emailFillError) {
      if (this.state.emailFillErrorLeavesSignedIn) {
        this.state.url = 'https://myaccount.google.com/';
      }
      this.state.emailFillFailed = true;
      throw new Error('Email fill failed');
    }
    if (this.selector.includes('totpPin') && this.state.totpFillError) {
      throw new Error('TOTP fill failed');
    }
    if (this.selector.includes('password')) {
      this.state.passwordFilled = value;
    } else if (
      this.selector.includes('totpPin') ||
      this.selector.includes('one-time-code') ||
      this.selector.includes('type="tel"')
    ) {
      this.state.totpFilled = value;
    } else {
      this.state.emailFilled = value;
    }
  };

  isVisible = (): boolean => {
    if (this.selector.includes('identifierNext')) {
      return this.state.emailFilled !== null;
    }
    if (this.selector.includes('passwordNext')) {
      return this.state.passwordFilled !== null;
    }
    if (this.selector.includes('type="email"')) {
      return this.state.emailVisible ?? true;
    }
    if (this.selector.includes('type="password"')) {
      return this.state.emailFilled !== null;
    }
    if (
      this.selector.includes('totpPin') ||
      this.selector.includes('one-time-code')
    ) {
      return this.state.totpVisible ?? this.state.authenticatorSelected;
    }
    if (this.selector.includes('type="tel"')) {
      return this.state.totpVisible ?? this.state.authenticatorSelected;
    }
    if (
      this.selector.includes('Try another way') ||
      this.selector.includes('別の方法を試す')
    ) {
      return (
        this.state.passwordSubmitted &&
        (this.state.tryAnotherWayVisible ?? true)
      );
    }
    if (
      this.selector.includes('Get a verification code') ||
      this.selector.includes('Google 認証システム')
    ) {
      return (
        (this.state.tryAnotherWaySelected ||
          /challenge\/selection/i.test(this.state.url)) &&
        (this.state.authenticatorVisible ?? true)
      );
    }
    if (this.selector.includes('totpNext')) {
      return this.state.totpFilled !== null;
    }
    if (this.selector.includes('Caption settings')) {
      return this.state.captionSettingsVisible ?? false;
    }
    if (
      this.selector.includes('aria-label="字幕"') ||
      this.selector.includes('aria-label="Captions"') ||
      this.selector.includes('aria-label="Live captions"')
    ) {
      return this.state.captionRegionVisible ?? false;
    }
    if (this.selector.includes('マイクの使用')) {
      return (
        (this.state.voiceAudioConsentVisible ?? false) &&
        (this.state.voiceAudioConsentLabel ?? 'マイクの使用') === 'マイクの使用'
      );
    }
    if (this.selector.includes('Use microphone')) {
      return (
        (this.state.voiceAudioConsentVisible ?? false) &&
        (this.state.voiceAudioConsentLabel ?? 'マイクの使用') ===
          'Use microphone'
      );
    }
    if (this.selector.includes('マイクをオン')) {
      return (
        (this.state.voiceTurnOnMicrophoneVisible ?? false) &&
        (this.state.voiceTurnOnMicrophoneLabel ?? 'マイクをオン') ===
          'マイクをオン'
      );
    }
    if (this.selector.includes('Turn on microphone')) {
      return (
        (this.state.voiceTurnOnMicrophoneVisible ?? false) &&
        (this.state.voiceTurnOnMicrophoneLabel ?? 'マイクをオン') ===
          'Turn on microphone'
      );
    }
    if (this.selector.includes('join-button-')) {
      return true;
    }
    if (
      this.selector.includes('このデバイスでも参加') ||
      this.selector.includes('今すぐ参加') ||
      this.selector.includes('参加をリクエスト')
    ) {
      return true;
    }
    return false;
  };
}

class FakePage {
  constructor(readonly state: FakePageState) {}

  goto = async (url: string, options?: unknown): Promise<void> => {
    this.state.gotoOptions = options;
    if (!this.state.url.startsWith('https://myaccount.google.com/')) {
      const signedOutUrl =
        url === 'https://myaccount.google.com/'
          ? 'https://www.google.com/account/about/'
          : url;
      this.state.url = this.state.gotoResultUrl ?? signedOutUrl;
    }
  };

  close = async (): Promise<void> => {
    this.state.closeCalls = (this.state.closeCalls ?? 0) + 1;
  };

  waitForTimeout = async (milliseconds?: number): Promise<void> => {
    if (milliseconds !== undefined) {
      this.state.waitForTimeoutCalls?.push(milliseconds);
      this.state.waitedForTimeoutMs =
        (this.state.waitedForTimeoutMs ?? 0) + milliseconds;
      if (
        this.state.slowRedirectAfterMs !== undefined &&
        this.state.waitedForTimeoutMs >= this.state.slowRedirectAfterMs
      ) {
        this.state.url = 'https://myaccount.google.com/';
      }
    }
  };

  screenshot = async (): Promise<void> => undefined;

  url = (): string => {
    if (this.state.emailFillFailed) {
      this.state.postEmailFailureUrlReads =
        (this.state.postEmailFailureUrlReads ?? 0) + 1;
    }
    return this.state.url;
  };

  locator = (selector: string): FakeLocator =>
    new FakeLocator(this.state, selector);

  keyboard = { press: async (): Promise<void> => undefined };

  setViewportSize = async (): Promise<void> => undefined;

  evaluate = async <Result, Argument>(
    pageFunction: (argument: Argument) => Result,
    argument: Argument,
  ): Promise<Result> => {
    this.state.captionEvaluationCalls =
      (this.state.captionEvaluationCalls ?? 0) + 1;
    if (this.state.captionEvaluationErrors?.length) {
      const evaluationError = this.state.captionEvaluationErrors.shift();
      if (evaluationError) {
        throw evaluationError;
      }
    }
    if (this.state.captionEvaluationError) {
      throw this.state.captionEvaluationError;
    }
    if (this.state.participantNames !== undefined) {
      const callNumber = this.state.participantEvaluationCalls ?? 0;
      this.state.participantEvaluationCalls = callNumber + 1;
      return (
        callNumber === 0
          ? this.state.participantNames
          : (this.state.activeSpeakerNames ?? [])
      ) as Result;
    }
    if (this.state.participantDom !== undefined) {
      const globalRecord = globalThis as Record<string, unknown>;
      const previousDocument = globalRecord.document;
      globalRecord.document = this.state.participantDom;
      try {
        return pageFunction(argument);
      } finally {
        if (previousDocument === undefined) delete globalRecord.document;
        else globalRecord.document = previousDocument;
      }
    }
    if (this.state.captionRows) {
      return this.state.captionRows as Result;
    }
    return pageFunction(undefined as Argument);
  };
}

const createRepository = (
  page: FakePage,
  totpGenerator: TotpGenerator,
  transcriptRepository: TranscriptRepository = {
    writeLine: () => undefined,
    event: () => undefined,
  },
  voiceAudioDevices?: {
    speakerSinkName: string;
    meetingAudioSourceName: string;
    micSinkName: string;
    micCaptureSourceName: string;
  },
  repositoryOptions: Partial<
    ConstructorParameters<typeof PlaywrightMeetSessionRepository>[3]
  > = {},
): PlaywrightMeetSessionRepository => {
  const environmentVariableReader: EnvironmentVariableReader = {
    read: () => null,
  };
  const repository = new PlaywrightMeetSessionRepository(
    transcriptRepository,
    totpGenerator,
    environmentVariableReader,
    {
      headful: false,
      screenshotDir: '/tmp',
      voiceAudioDevices,
      ...repositoryOptions,
    },
  );
  (repository as unknown as { page: Page }).page = page as unknown as Page;
  return repository;
};

describe('PlaywrightMeetSessionRepository voice consent joins', () => {
  it.each([
    ['existing device', 'joinViaExistingDevice', ['このデバイスでも参加']],
    ['lone', 'joinViaLone', ['今すぐ参加']],
    ['plain', 'joinViaPlainButton', ['今すぐ参加']],
    ['ask to join', 'joinViaAskToJoin', ['参加をリクエスト']],
  ] as const)(
    'prepares the microphone before %s join',
    async (_name, method, joinLabels) => {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        voiceAudioConsentVisible: true,
        voiceTurnOnMicrophoneVisible: true,
        voiceClicks: [],
        joinButtonLabels: joinLabels,
      };
      const actions: string[] = [];
      const page = new FakePage(state);
      const repository = createRepository(
        page,
        { generate: () => '654321' },
        {
          writeLine: () => undefined,
          event: () => undefined,
        },
        {
          speakerSinkName: 'speaker',
          meetingAudioSourceName: 'meeting-source',
          micSinkName: 'mic-sink',
          micCaptureSourceName: 'mic-capture',
        },
      );
      (
        repository as unknown as {
          context: {
            grantPermissions: (
              permissions: string[],
              options: { origin: string },
            ) => Promise<void>;
          };
        }
      ).context = {
        grantPermissions: async (
          permissions: string[],
          options: { origin: string },
        ) => {
          actions.push(`permission:${permissions.join(',')}:${options.origin}`);
        },
      };
      const originalVoiceClicks = state.voiceClicks!;
      state.voiceClicks = new Proxy(originalVoiceClicks, {
        get(target, property, receiver) {
          if (property === 'push') {
            return (...values: string[]) => {
              actions.push(values[0]);
              return target.push(...values);
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });

      await (repository as unknown as Record<string, () => Promise<void>>)[
        method
      ]();

      expect(actions).toEqual([
        'permission:microphone:https://meet.google.com',
        expect.stringMatching(/マイクの使用|Use microphone/),
        expect.stringMatching(/マイクをオン|Turn on microphone/),
        expect.any(String),
      ]);
    },
  );

  it('does not prepare the microphone outside voice mode', async () => {
    const state: FakePageState = {
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      voiceClicks: [],
    };
    const actions: string[] = [];
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });
    (
      repository as unknown as {
        context: {
          grantPermissions: (
            permissions: string[],
            options: { origin: string },
          ) => Promise<void>;
        };
      }
    ).context = {
      grantPermissions: async (): Promise<void> => {
        actions.push('permission');
      },
    };

    await repository.joinViaExistingDevice();

    expect(actions).toEqual([]);
    expect(state.voiceClicks).toEqual(['このデバイスでも参加']);
  });
});

describe('PlaywrightMeetSessionRepository recording screen presenter', () => {
  it('reads the notranslate name from each participant tile and ignores the bot tile controls', async () => {
    const node = (
      participantId: string,
      name: string,
      attributes: Array<{ name: string; value: string }> = [],
    ): ParticipantDomNode => ({
      getAttribute: (attributeName) =>
        attributeName === 'data-participant-id'
          ? participantId
          : (attributes.find((attribute) => attribute.name === attributeName)
              ?.value ?? null),
      querySelector: (selector) =>
        selector === '.notranslate'
          ? {
              getAttribute: () => null,
              querySelector: () => null,
              querySelectorAll: () => [],
              attributes: [],
              className: 'notranslate',
              textContent: name,
            }
          : selector === '[aria-label]' && attributes.length > 0
            ? {
                getAttribute: (attributeName) =>
                  attributes.find(
                    (attribute) => attribute.name === attributeName,
                  )?.value ?? null,
                querySelector: () => null,
                querySelectorAll: () => [],
                attributes,
                className: '',
                textContent: '',
              }
            : null,
      querySelectorAll: (selector) =>
        selector === 'button' && attributes.length > 0
          ? [
              {
                getAttribute: (attributeName) =>
                  attributes.find(
                    (attribute) => attribute.name === attributeName,
                  )?.value ?? null,
                querySelector: () => null,
                querySelectorAll: () => [],
                attributes,
                className: 'button',
                textContent: '',
              },
            ]
          : selector === '*'
            ? [
                {
                  getAttribute: () => null,
                  querySelector: () => null,
                  querySelectorAll: () => [],
                  attributes: [],
                  className: 'notranslate',
                  textContent: name,
                },
              ]
            : [],
      attributes,
      className: '',
      textContent: '',
    });
    const state: FakePageState = {
      url: 'https://meet.google.com/abc-defg-hij',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      participantDom: {
        querySelectorAll: (selector) =>
          selector === '[data-participant-id]'
            ? [
                node('bot-tile', 'Example Bot', [
                  { name: 'aria-label', value: '背景とエフェクト' },
                ]),
                node('guest-tile', 'Example Bot'),
              ]
            : [],
      },
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });

    await expect(
      (
        repository as unknown as {
          listOtherParticipantNames: () => Promise<string[]>;
          listActiveSpeakerNames: () => Promise<string[]>;
        }
      ).listOtherParticipantNames(),
    ).resolves.toEqual(['Example Bot']);
    await expect(
      (
        repository as unknown as {
          listOtherParticipantNames: () => Promise<string[]>;
          listActiveSpeakerNames: () => Promise<string[]>;
        }
      ).listActiveSpeakerNames(),
    ).resolves.toEqual([]);
  });

  it('updates the recording caption and active-speaker frame through the page', async () => {
    const calls = {
      caption: jest.fn(),
      activeSpeaker: jest.fn(),
    };
    const page = {
      evaluate: async <Result, Argument>(
        pageFunction: (argument: Argument) => Result,
        argument: Argument,
      ): Promise<Result> => pageFunction(argument),
    };
    const originalWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      __setRecordingCaption: calls.caption,
      __setRecordingActiveSpeaker: calls.activeSpeaker,
    };
    try {
      const repository = createRepository(page as unknown as FakePage, {
        generate: () => '654321',
      });
      const presenter = repository as unknown as {
        showCaption: (caption: {
          speakerName: string;
          text: string;
        }) => Promise<void>;
        showActiveSpeaker: (speakerName: string | null) => Promise<void>;
      };

      await presenter.showCaption({ speakerName: '山田', text: '質問です' });
      await presenter.showActiveSpeaker('山田');
      await presenter.showActiveSpeaker(null);

      expect(calls.caption).toHaveBeenCalledWith('山田', '質問です');
      expect(calls.activeSpeaker).toHaveBeenNthCalledWith(1, '山田');
      expect(calls.activeSpeaker).toHaveBeenNthCalledWith(2, null);
    } finally {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
  });

  it('uses the configured facilitator name and company when applying the recording layout', async () => {
    let script = '';
    const page = {
      evaluate: async (
        _pageFunction: unknown,
        argument: string,
      ): Promise<void> => {
        script = argument;
      },
    };
    const repository = createRepository(
      page as unknown as FakePage,
      { generate: () => '654321' },
      undefined,
      undefined,
      { facilitatorName: '案内役', companyName: 'サンプル製作所' },
    );

    await repository.applyRecordingLayout();

    expect(script).toContain('案内役');
    expect(script).toContain('サンプル製作所');
  });

  it('does not retain the old multi-second fixed waits while enabling captions', async () => {
    const state: FakePageState = {
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      captionSettingsVisible: true,
      captionSelected: true,
      waitForTimeoutCalls: [],
    };
    installCaptionLanguageDocument('english', 'Japanese', true, state);
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });

    await repository.enableJapaneseCaptions();

    expect(
      state.waitForTimeoutCalls?.every((milliseconds) => milliseconds <= 100),
    ).toBe(true);
  });
});

describe('PlaywrightMeetSessionRepository audio routing', () => {
  class FakeAudioDestinationNode {}
  const voiceAudioDevices = {
    speakerSinkName: 'speaker',
    meetingAudioSourceName: 'meeting-source',
    micSinkName: 'mic-sink',
    micCaptureSourceName: 'mic-capture',
  };

  it('does not install a microphone tap without voice audio devices', async () => {
    let initScript: ((devices: unknown) => void) | null = null;
    const page = {
      exposeFunction: async (): Promise<void> => undefined,
      addInitScript: async (
        script: (devices: unknown) => void,
      ): Promise<void> => {
        initScript = script;
      },
    };
    const repository = createRepository(page as unknown as FakePage, {
      generate: () => '654321',
    });
    await (
      repository as unknown as {
        installAudioRouting: (targetPage: unknown) => Promise<void>;
      }
    ).installAudioRouting(page);

    const requestedConstraints = { audio: { echoCancellation: true } };
    let captureCalls = 0;
    const originalNavigator = (globalThis as Record<string, unknown>).navigator;
    try {
      (globalThis as Record<string, unknown>).navigator = {
        mediaDevices: {
          enumerateDevices: async () => [],
          getUserMedia: async (constraints: unknown) => {
            captureCalls += 1;
            expect(constraints).toBe(requestedConstraints);
            return { getTracks: () => [] };
          },
        },
      };
      initScript!(undefined);
      await (
        globalThis.navigator as unknown as {
          mediaDevices: {
            getUserMedia: (constraints: unknown) => Promise<unknown>;
          };
        }
      ).mediaDevices.getUserMedia(requestedConstraints);
      expect(captureCalls).toBe(1);
    } finally {
      (globalThis as Record<string, unknown>).navigator = originalNavigator;
    }
  });

  it.each([
    {
      name: 'returns the captured stream and records its audio tracks',
      capture: async () => {
        const audioTracks = [{ id: 'microphone-track-1' }];
        const stream = {
          getAudioTracks: () => audioTracks,
          getTracks: () => audioTracks,
        };
        return stream;
      },
      expected: 'success',
    },
    {
      name: 'rejects and reports a stream with no audio tracks',
      capture: async () => ({ getAudioTracks: () => [], getTracks: () => [] }),
      expected: 'zero-tracks',
    },
    {
      name: 'reports and rethrows a capture failure',
      capture: async () => {
        throw new Error('microphone capture failed');
      },
      expected: 'capture-failure',
    },
  ] as const)('$name', async ({ capture, expected }) => {
    let initScript: ((devices: unknown) => void) | null = null;
    const page = {
      exposeFunction: async (): Promise<void> => undefined,
      addInitScript: async (
        script: (devices: unknown) => void,
      ): Promise<void> => {
        initScript = script;
      },
    };
    const repository = createRepository(
      page as unknown as FakePage,
      { generate: () => '654321' },
      undefined,
      voiceAudioDevices,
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
    const reportedMessages: string[] = [];
    const failures: string[] = [];
    let capturedStream: unknown;
    const originalGetUserMedia = async (constraints: unknown) => {
      expect(constraints).toHaveProperty('audio');
      capturedStream = await capture();
      return capturedStream;
    };
    try {
      const windowObject: Record<string, unknown> = {
        __meetOutgoingAudioTracks: [],
        __meetOutgoingAudioTapFailures: failures,
        reportMeetAudioTapFailure: (message: string) => {
          reportedMessages.push(message);
        },
      };
      windowObject.top = windowObject;
      (globalThis as Record<string, unknown>).window = windowObject;
      (globalThis as Record<string, unknown>).document = {
        addEventListener: () => undefined,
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
          getUserMedia: originalGetUserMedia,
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

      if (expected === 'success') {
        const result = await getUserMedia({ audio: true });
        expect(result).toBe(capturedStream);
        expect(windowObject.__meetOutgoingAudioTracks).toEqual(
          (result as { getAudioTracks: () => unknown[] }).getAudioTracks(),
        );
        expect(failures).toEqual([]);
        expect(reportedMessages).toEqual([]);
      } else if (expected === 'zero-tracks') {
        await expect(getUserMedia({ audio: true })).rejects.toThrow();
        expect(failures).toHaveLength(1);
        expect(failures[0]).toEqual(expect.any(String));
        expect(reportedMessages).toEqual(failures);
      } else {
        const captureError = await getUserMedia({ audio: true }).catch(
          (error: unknown) => error,
        );
        expect(captureError).toBeInstanceOf(Error);
        expect((captureError as Error).message).toBe(
          'microphone capture failed',
        );
        expect(failures).toEqual(['microphone capture failed']);
        expect(reportedMessages).toEqual(failures);
      }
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

  it('routes media and AudioContext output to the configured speaker once', async () => {
    let initScript: ((devices: unknown) => void) | null = null;
    const page = {
      exposeFunction: async (): Promise<void> => undefined,
      addInitScript: async (
        script: (devices: unknown) => void,
        devices: unknown,
      ): Promise<void> => {
        initScript = script;
        expect(devices).toEqual({
          speakerSinkName: 'speaker',
          meetingAudioSourceName: 'meeting-source',
          micSinkName: 'mic-sink',
          micCaptureSourceName: 'mic-capture',
        });
      },
    };
    const repository = createRepository(
      page as unknown as FakePage,
      { generate: () => '654321' },
      undefined,
      {
        speakerSinkName: 'speaker',
        meetingAudioSourceName: 'meeting-source',
        micSinkName: 'mic-sink',
        micCaptureSourceName: 'mic-capture',
      },
    );

    await (
      repository as unknown as {
        installAudioRouting: (targetPage: unknown) => Promise<void>;
      }
    ).installAudioRouting(page);
    expect(initScript).not.toBeNull();

    const sinkAssignments: string[] = [];
    class FakeMediaElement {
      srcObject: unknown;
      async setSinkId(deviceId: string): Promise<void> {
        sinkAssignments.push(`media:${deviceId}`);
      }
      async play(): Promise<void> {}
    }
    class FakeAudioDestinationNode {}
    class FakeAudioNode {
      context: FakeAudioContext;
      constructor(context: FakeAudioContext) {
        this.context = context;
      }
      connect(destination: unknown): unknown {
        void destination;
        return this;
      }
    }
    class FakeAudioContext {
      destination = new FakeAudioDestinationNode();
      setSinkId = async (deviceId: string): Promise<void> => {
        sinkAssignments.push(`context:${deviceId}`);
      };
      createMediaStreamDestination = () => ({
        stream: { getAudioTracks: () => [{}] },
      });
    }
    const playingListeners: Array<(event: { target: unknown }) => void> = [];
    const mediaElement = new FakeMediaElement();
    const audioContext = new FakeAudioContext();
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
        __meetRemoteAudioTracks: [],
      };
      windowObject.top = windowObject;
      (globalThis as Record<string, unknown>).window = windowObject;
      (globalThis as Record<string, unknown>).document = {
        addEventListener: (
          _type: string,
          listener: (event: { target: unknown }) => void,
        ) => playingListeners.push(listener),
        createElement: () => {
          throw new Error('unexpected extra audio element');
        },
      };
      (globalThis as Record<string, unknown>).navigator = {
        mediaDevices: {
          enumerateDevices: async () => [
            { kind: 'audiooutput', label: 'speaker', deviceId: 'speaker-id' },
            {
              kind: 'audioinput',
              label: 'mic-capture',
              deviceId: 'mic-id',
            },
          ],
          getUserMedia: async () => ({ getTracks: () => [] }),
        },
      };
      (globalThis as Record<string, unknown>).AudioNode = FakeAudioNode;
      (globalThis as Record<string, unknown>).AudioDestinationNode =
        FakeAudioDestinationNode;
      (globalThis as Record<string, unknown>).HTMLMediaElement =
        FakeMediaElement;

      initScript!({
        speakerSinkName: 'speaker',
        meetingAudioSourceName: 'meeting-source',
        micSinkName: 'mic-sink',
        micCaptureSourceName: 'mic-capture',
      });
      await mediaElement.play();
      for (const listener of playingListeners) {
        listener({ target: mediaElement });
      }
      new FakeAudioNode(audioContext).connect(audioContext.destination);
      new FakeAudioNode(audioContext).connect(audioContext.destination);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(sinkAssignments).toEqual([
        'media:speaker-id',
        'context:speaker-id',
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

  const audioTapCases = [
    {
      name: 'context without media stream destination',
      createContext: () => ({ destination: new FakeAudioDestinationNode() }),
      expectedReport: 'createMediaStreamDestination',
      expectedTracks: [],
      expectedFailures: ['createMediaStreamDestination'],
    },
    {
      name: 'media stream destination creation failure',
      createContext: () => ({
        destination: new FakeAudioDestinationNode(),
        createMediaStreamDestination: () => {
          throw new Error('tap destination is unavailable');
        },
      }),
      expectedReport: 'tap destination is unavailable',
      expectedTracks: [],
      expectedFailures: ['tap destination is unavailable'],
    },
    {
      name: 'tap connection failure',
      createContext: () => ({
        destination: new FakeAudioDestinationNode(),
        createMediaStreamDestination: () => ({
          stream: { getAudioTracks: () => [{}] },
        }),
      }),
      expectedReport: 'tap connection is unavailable',
      expectedTracks: [],
      expectedFailures: ['tap connection is unavailable'],
      tapConnectionError: new Error('tap connection is unavailable'),
    },
    {
      name: 'offline context',
      createContext: () => ({
        destination: new FakeAudioDestinationNode(),
        createMediaStreamDestination: () => ({
          stream: { getAudioTracks: () => [{}] },
        }),
      }),
      expectedReport: null,
      expectedTracks: [],
      expectedFailures: [],
      offline: true,
    },
    {
      name: 'normal context',
      createContext: () => ({
        destination: new FakeAudioDestinationNode(),
        createMediaStreamDestination: () => ({
          stream: { getAudioTracks: () => [{}] },
        }),
      }),
      expectedReport: null,
      expectedTracks: [{}],
      expectedFailures: [],
    },
  ].flatMap((testCase) => [
    {
      ...testCase,
      name: `${testCase.name} without voice audio devices`,
      devices: undefined,
    },
    {
      ...testCase,
      name: `${testCase.name} with voice audio devices`,
      devices: voiceAudioDevices,
    },
  ]);

  it.each(audioTapCases)('handles $name audio tap setup', async (testCase) => {
    let initScript: ((devices: unknown) => void) | null = null;
    let reportMeetAudioTapFailure: ((message: string) => void) | null = null;
    const eventLines: string[] = [];
    const setupCalls: string[] = [];
    const page = {
      exposeFunction: async (
        name: string,
        handler: (message: string) => void,
      ): Promise<void> => {
        setupCalls.push('exposeFunction');
        expect(name).toBe('reportMeetAudioTapFailure');
        reportMeetAudioTapFailure = handler;
      },
      addInitScript: async (
        script: (devices: unknown) => void,
      ): Promise<void> => {
        setupCalls.push('addInitScript');
        initScript = script;
      },
    };
    const repository = createRepository(
      page as unknown as FakePage,
      { generate: () => '654321' },
      { writeLine: () => undefined, event: (line) => eventLines.push(line) },
      testCase.devices,
    );

    await (
      repository as unknown as {
        installAudioRouting: (targetPage: unknown) => Promise<void>;
      }
    ).installAudioRouting(page);
    expect(initScript).not.toBeNull();
    expect(setupCalls).toEqual(['exposeFunction', 'addInitScript']);

    const originalConnectResult = { originalConnect: true };
    class FakeAudioNode {
      context: { destination: FakeAudioDestinationNode };
      constructor(context: { destination: FakeAudioDestinationNode }) {
        this.context = context;
      }
      connect(destination: unknown): unknown {
        if (
          testCase.tapConnectionError &&
          (destination as { isTapDestination?: boolean } | null)
            ?.isTapDestination
        ) {
          throw testCase.tapConnectionError;
        }
        return originalConnectResult;
      }
    }
    const originalWindow = (globalThis as Record<string, unknown>).window;
    const originalDocument = (globalThis as Record<string, unknown>).document;
    const originalNavigator = (globalThis as Record<string, unknown>).navigator;
    const originalAudioNode = (globalThis as Record<string, unknown>).AudioNode;
    const originalAudioDestinationNode = (globalThis as Record<string, unknown>)
      .AudioDestinationNode;
    const originalHtmlMediaElement = (globalThis as Record<string, unknown>)
      .HTMLMediaElement;
    const originalOfflineAudioContext = (globalThis as Record<string, unknown>)
      .OfflineAudioContext;
    try {
      const windowObject: Record<string, unknown> = {
        __meetRemoteAudioTracks: [],
        __meetAudioTapFailures: [],
      };
      windowObject.top = windowObject;
      (globalThis as Record<string, unknown>).window = windowObject;
      (globalThis as Record<string, unknown>).document = {
        addEventListener: () => undefined,
      };
      (globalThis as Record<string, unknown>).navigator = {
        mediaDevices: {
          enumerateDevices: async () => [],
          getUserMedia: async () => ({ getTracks: () => [] }),
        },
      };
      (globalThis as Record<string, unknown>).AudioNode = FakeAudioNode;
      (globalThis as Record<string, unknown>).AudioDestinationNode =
        FakeAudioDestinationNode;
      (globalThis as Record<string, unknown>).HTMLMediaElement =
        class FakeMediaElement {};
      if (testCase.offline) {
        (globalThis as Record<string, unknown>).OfflineAudioContext =
          class OfflineAudioContext {};
      } else {
        delete (globalThis as Record<string, unknown>).OfflineAudioContext;
      }
      windowObject.reportMeetAudioTapFailure = (message: string) => {
        reportMeetAudioTapFailure?.(message);
      };
      initScript!(testCase.devices);

      const audioContext = testCase.createContext() as {
        destination: FakeAudioDestinationNode;
        createMediaStreamDestination?: () => {
          stream: { getAudioTracks: () => unknown[] };
        };
      };
      if (testCase.tapConnectionError) {
        const tapDestination = audioContext.createMediaStreamDestination!();
        Object.assign(tapDestination, { isTapDestination: true });
        audioContext.createMediaStreamDestination = () => tapDestination;
      }
      if (testCase.offline) {
        Object.setPrototypeOf(
          audioContext,
          (globalThis as Record<string, unknown>).OfflineAudioContext as object,
        );
      }
      const result = new FakeAudioNode(audioContext).connect(
        audioContext.destination,
      );

      expect(result).toBe(originalConnectResult);
      expect(windowObject.__meetRemoteAudioTracks).toEqual(
        testCase.expectedTracks,
      );
      expect(windowObject.__meetAudioTapFailures).toEqual(
        testCase.expectedFailures,
      );
      expect(eventLines).toEqual(
        testCase.expectedReport
          ? [expect.stringMatching(/^Audio tap setup failed/)]
          : [],
      );
      if (testCase.expectedReport) {
        expect(eventLines[0]).toContain(testCase.expectedReport);
      }
    } finally {
      (globalThis as Record<string, unknown>).window = originalWindow;
      (globalThis as Record<string, unknown>).document = originalDocument;
      (globalThis as Record<string, unknown>).navigator = originalNavigator;
      (globalThis as Record<string, unknown>).AudioNode = originalAudioNode;
      (globalThis as Record<string, unknown>).AudioDestinationNode =
        originalAudioDestinationNode;
      (globalThis as Record<string, unknown>).HTMLMediaElement =
        originalHtmlMediaElement;
      (globalThis as Record<string, unknown>).OfflineAudioContext =
        originalOfflineAudioContext;
    }
  });
});

const installCaptionLanguageDocument = (
  display: 'japanese' | 'english',
  optionText: string,
  selectionWorks: boolean,
  state: FakePageState,
  selectionDelayMs = 0,
): void => {
  const displayLanguageLabel =
    display === 'japanese' ? '会議の言語' : 'Meeting language';
  let optionAriaSelected: string | null = null;
  const combobox = {
    getAttribute: (name: string): string | null =>
      name === 'aria-label' ? displayLanguageLabel : null,
    innerText: '',
    click: () => undefined,
  };
  const option = {
    getAttribute: (name: string): string | null => {
      if (name !== 'aria-selected') {
        return null;
      }
      state.captionSelectionCheckedAt = Date.now();
      state.captionSelected = optionAriaSelected === 'true';
      return optionAriaSelected;
    },
    innerText: optionText,
    click: () => {
      state.captionOptionClickedAt = Date.now();
      if (selectionWorks) {
        const markSelected = () => {
          optionAriaSelected = 'true';
          state.captionSelected = true;
        };
        if (selectionDelayMs === 0) {
          markSelected();
        } else {
          setTimeout(markSelected, selectionDelayMs);
        }
      }
    },
  };
  (globalThis as unknown as { document: unknown }).document = {
    querySelector: (selector: string) =>
      selector.includes(`aria-label="${displayLanguageLabel}"`)
        ? combobox
        : null,
    querySelectorAll: () => [option],
  };
};

describe('PlaywrightMeetSessionRepository sign-in', () => {
  const challengeLabels = [
    ['Try another way', 'Get a verification code'],
    ['別の方法を試す', 'Google 認証システム'],
  ];

  it.each(challengeLabels)(
    'completes the device prompt with the %s authenticator option',
    async (tryAnotherWayLabel, authenticatorLabel) => {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
      };
      const page = new FakePage(state);
      const totpGenerator: TotpGenerator = {
        generate: (secret) => {
          expect(secret).toBe('totp-secret');
          return '654321';
        },
      };
      const repository = createRepository(page, totpGenerator);
      const credential: GoogleCredential = {
        email: 'account@example.com',
        password: 'password',
        totpSecret: 'totp-secret',
      };

      const result = await repository.signInIfNeeded(credential);

      expect(result).toBe('signed-in');
      expect(state.clickedLabels).toEqual(
        expect.arrayContaining([tryAnotherWayLabel, authenticatorLabel]),
      );
      expect(state.totpFilled).toBe('654321');
    },
  );

  const selectionPageCases: Array<{
    name: string;
    totpSecret: string | null;
    stateOverrides: Partial<FakePageState>;
    expectedResult: string;
    expectedClickedLabels: string[];
    expectedTotp: string | null;
    expectedGenerateCalls: number;
  }> = [
    {
      name: 'selects the listed authenticator option directly',
      totpSecret: 'totp-secret',
      stateOverrides: {},
      expectedResult: 'signed-in',
      expectedClickedLabels: ['Get a verification code'],
      expectedTotp: '654321',
      expectedGenerateCalls: 1,
    },
    {
      name: 'blocks without a TOTP secret',
      totpSecret: null,
      stateOverrides: {},
      expectedResult: 'challenge-blocked',
      expectedClickedLabels: [],
      expectedTotp: null,
      expectedGenerateCalls: 0,
    },
    {
      name: 'blocks when the authenticator option is absent',
      totpSecret: 'totp-secret',
      stateOverrides: { authenticatorVisible: false },
      expectedResult: 'challenge-blocked',
      expectedClickedLabels: [],
      expectedTotp: null,
      expectedGenerateCalls: 0,
    },
    {
      name: 'blocks when the TOTP input stays hidden after selection',
      totpSecret: 'totp-secret',
      stateOverrides: { totpVisible: false },
      expectedResult: 'challenge-blocked',
      expectedClickedLabels: ['Get a verification code'],
      expectedTotp: null,
      expectedGenerateCalls: 0,
    },
  ];

  it.each(selectionPageCases)(
    '$name on the challenge selection page',
    async ({
      totpSecret,
      stateOverrides,
      expectedResult,
      expectedClickedLabels,
      expectedTotp,
      expectedGenerateCalls,
    }) => {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        passwordSubmitUrl:
          'https://accounts.google.com/v3/signin/challenge/selection?TL=x',
        ...stateOverrides,
      };
      const page = new FakePage(state);
      let generateCalls = 0;
      const repository = createRepository(page, {
        generate: (secret) => {
          generateCalls += 1;
          expect(secret).toBe('totp-secret');
          return '654321';
        },
      });

      const result = await repository.signInIfNeeded({
        email: 'account@example.com',
        password: 'password',
        totpSecret,
      });

      expect(result).toBe(expectedResult);
      expect(state.clickedLabels).toEqual(
        expect.arrayContaining(expectedClickedLabels),
      );
      expect(state.clickedLabels).not.toContain('Try another way');
      expect(state.clickedLabels).not.toContain('別の方法を試す');
      expect(state.totpFilled).toBe(expectedTotp);
      expect(generateCalls).toBe(expectedGenerateCalls);
    },
  );

  it('reports the device prompt as blocked without TOTP', async () => {
    const state: FakePageState = {
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
    };
    const page = new FakePage(state);
    const repository = createRepository(page, {
      generate: () => {
        throw new Error('TOTP must not be generated');
      },
    });

    const result = await repository.signInIfNeeded({
      email: 'account@example.com',
      password: 'password',
      totpSecret: null,
    });

    expect(result).toBe('challenge-blocked');
    expect(state.clickedLabels).not.toEqual(
      expect.arrayContaining(['Try another way', '別の方法を試す']),
    );
  });

  const devicePromptFallbackCases: Array<{
    name: string;
    stateOverrides: Partial<FakePageState>;
    expectedResult: string;
    expectedClickedLabels: string[];
  }> = [
    {
      name: 'Try another way is absent',
      stateOverrides: { tryAnotherWayVisible: false },
      expectedResult: 'challenge-blocked',
      expectedClickedLabels: [],
    },
    {
      name: 'no Google Authenticator option appears',
      stateOverrides: { authenticatorVisible: false },
      expectedResult: 'challenge-blocked',
      expectedClickedLabels: ['Try another way', '別の方法を試す'],
    },
    {
      name: 'the TOTP input never becomes visible',
      stateOverrides: { totpVisible: false },
      expectedResult: 'challenge-blocked',
      expectedClickedLabels: [
        'Try another way',
        '別の方法を試す',
        'Get a verification code',
        'Google 認証システム',
      ],
    },
    {
      name: 'the TOTP code fill throws',
      stateOverrides: { totpFillError: true },
      expectedResult: 'challenge-blocked',
      expectedClickedLabels: [
        'Try another way',
        '別の方法を試す',
        'Get a verification code',
        'Google 認証システム',
      ],
    },
    {
      name: 'the page is not the device prompt challenge',
      stateOverrides: {
        passwordSubmitUrl: 'https://myaccount.google.com/',
        totpVisible: false,
      },
      expectedResult: 'signed-in',
      expectedClickedLabels: [],
    },
  ];

  it.each(devicePromptFallbackCases)(
    '$name keeps the expected sign-in result and does not enter TOTP after failure',
    async ({ stateOverrides, expectedResult, expectedClickedLabels }) => {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        ...stateOverrides,
      };
      const page = new FakePage(state);
      const repository = createRepository(page, {
        generate: () => '654321',
      });

      const result = await repository.signInIfNeeded({
        email: 'account@example.com',
        password: 'password',
        totpSecret: 'totp-secret',
      });

      expect(result).toBe(expectedResult);
      expect(state.totpFilled).toBeNull();
      expect(state.clickedLabels).toEqual(
        expect.arrayContaining(expectedClickedLabels),
      );
      for (const label of ['Try another way', '別の方法を試す'].filter(
        (candidate) => !expectedClickedLabels.includes(candidate),
      )) {
        expect(state.clickedLabels).not.toContain(label);
      }
    },
  );
});

describe('PlaywrightMeetSessionRepository session safeguards', () => {
  it('rejects email input failures instead of treating the page as authenticated', async () => {
    const state: FakePageState = {
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      emailFillError: true,
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });

    await expect(
      repository.signInIfNeeded({
        email: 'account@example.com',
        password: null,
        totpSecret: null,
      }),
    ).rejects.toThrow('Email input');
  });

  it('returns already-signed-in when email input fails on a verified signed-in page', async () => {
    const state: FakePageState = {
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      emailFillError: true,
      emailFillErrorLeavesSignedIn: true,
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });

    await expect(
      repository.signInIfNeeded({
        email: 'account@example.com',
        password: null,
        totpSecret: null,
      }),
    ).resolves.toBe('already-signed-in');
  });

  it('rejects email input failures when the page is not verified as signed in', async () => {
    const state: FakePageState = {
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      emailFillError: true,
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });

    await expect(
      repository.signInIfNeeded({
        email: 'account@example.com',
        password: null,
        totpSecret: null,
      }),
    ).rejects.toThrow('Email input');
    expect(state.postEmailFailureUrlReads).toBeGreaterThan(0);
  });

  it('flushes the last pending caption before closing the session', async () => {
    jest.useFakeTimers();
    try {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        captionRows: [{ speaker: 'Alice', text: 'last caption' }],
      };
      const lines: Array<{ speaker: string | null; text: string }> = [];
      const repository = createRepository(new FakePage(state), {
        generate: () => '654321',
      });

      await repository.observeCaptions((line) => {
        lines.push({ speaker: line.speaker, text: line.text });
      });
      await jest.advanceTimersByTimeAsync(400);
      await repository.close();

      expect(lines).toEqual([{ speaker: 'Alice', text: 'last caption' }]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('records caption extraction failures for monitoring', async () => {
    jest.useFakeTimers();
    try {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        captionEvaluationError: new Error('caption DOM unavailable'),
      };
      const events: string[] = [];
      const repository = createRepository(
        new FakePage(state),
        { generate: () => '654321' },
        {
          writeLine: () => undefined,
          event: (message) => events.push(message),
        },
      );

      await repository.observeCaptions(() => undefined);
      await jest.advanceTimersByTimeAsync(400);
      await repository.close();

      expect(events).toEqual([
        expect.stringContaining('Caption extraction failed'),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('escalates exactly once after 3 consecutive caption extraction failures and stops extracting after the third', async () => {
    jest.useFakeTimers();
    try {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        captionEvaluationErrors: [
          new Error('caption DOM unavailable'),
          new Error('caption DOM unavailable'),
          new Error('caption DOM unavailable'),
        ],
      };
      const events: string[] = [];
      const repository = createRepository(
        new FakePage(state),
        { generate: () => '654321' },
        {
          writeLine: () => undefined,
          event: (message) => events.push(message),
        },
      );

      await repository.observeCaptions(() => undefined);
      await jest.advanceTimersByTimeAsync(1200);
      await repository.close();

      expect(
        events.filter((message) =>
          message.includes('Caption extraction failed'),
        ),
      ).toHaveLength(3);
      expect(
        events.filter((message) => message.includes('3 consecutive')),
      ).toHaveLength(1);
      expect(state.captionEvaluationCalls).toBe(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not escalate after 2 failures, a successful extraction, then 2 failures because the streak resets', async () => {
    jest.useFakeTimers();
    try {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        captionRows: [],
        captionEvaluationErrors: [
          new Error('caption DOM unavailable'),
          new Error('caption DOM unavailable'),
          null,
          new Error('caption DOM unavailable'),
          new Error('caption DOM unavailable'),
        ],
      };
      const events: string[] = [];
      const repository = createRepository(
        new FakePage(state),
        { generate: () => '654321' },
        {
          writeLine: () => undefined,
          event: (message) => events.push(message),
        },
      );

      await repository.observeCaptions(() => undefined);
      await jest.advanceTimersByTimeAsync(2000);
      await repository.close();

      expect(
        events.filter((message) =>
          message.includes('Caption extraction failed'),
        ),
      ).toHaveLength(4);
      expect(events.some((message) => message.includes('3 consecutive'))).toBe(
        false,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    {
      name: 'Japanese display selects 日本語',
      display: 'japanese' as const,
      optionText: '日本語',
      selectionWorks: true,
      expectedSelected: true,
      expectedSuccess: true,
    },
    {
      name: 'English display selects Japanese',
      display: 'english' as const,
      optionText: 'Japanese',
      selectionWorks: true,
      expectedSelected: true,
      expectedSuccess: true,
    },
    {
      name: 'reports an option that did not become selected',
      display: 'english' as const,
      optionText: 'Japanese',
      selectionWorks: false,
      expectedSelected: false,
      expectedSuccess: false,
    },
  ])(
    '$name and validates the selected caption language',
    async ({
      display,
      optionText,
      selectionWorks,
      expectedSelected,
      expectedSuccess,
    }) => {
      const state: FakePageState = {
        url: '',
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        captionSettingsVisible: true,
        captionSelected: false,
      };
      const events: string[] = [];
      installCaptionLanguageDocument(
        display,
        optionText,
        selectionWorks,
        state,
      );
      const repository = createRepository(
        new FakePage(state),
        {
          generate: () => '654321',
        },
        {
          writeLine: () => undefined,
          event: (message) => events.push(message),
        },
      );

      await repository.enableJapaneseCaptions();
      await repository.setCaptionLanguageJapanese();

      expect(state.captionSelected).toBe(expectedSelected);
      expect(
        events.some((message) => message === 'Caption language set to 日本語.'),
      ).toBe(expectedSuccess);
    },
  );

  it('waits for delayed caption language selection before reporting success', async () => {
    const state: FakePageState = {
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      captionSettingsVisible: true,
      captionSelected: false,
      captionRegionVisible: true,
    };
    const events: string[] = [];
    installCaptionLanguageDocument('english', 'Japanese', true, state, 50);
    const repository = createRepository(
      new FakePage(state),
      { generate: () => '654321' },
      {
        writeLine: () => undefined,
        event: (message) => events.push(message),
      },
    );

    await repository.enableJapaneseCaptions();
    await repository.setCaptionLanguageJapanese();
    await new Promise((resolve) => setTimeout(resolve, 70));

    expect(state.captionSelected).toBe(true);
    expect(events).toContain('Caption language set to 日本語.');
  });

  it('reports failure and no success when the Japanese caption option never becomes selected', async () => {
    const state: FakePageState = {
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      captionSettingsVisible: true,
      captionSelected: false,
    };
    const events: string[] = [];
    installCaptionLanguageDocument('english', 'Japanese', false, state);
    const repository = createRepository(
      new FakePage(state),
      { generate: () => '654321' },
      {
        writeLine: () => undefined,
        event: (message) => events.push(message),
      },
    );

    await repository.enableJapaneseCaptions();
    await repository.setCaptionLanguageJapanese();

    expect(state.captionSelected).toBe(false);
    expect(state.captionSelectionCheckedAt).toBeDefined();
    expect(state.captionOptionClickedAt).toBeDefined();
    expect(
      state.captionSelectionCheckedAt! - state.captionOptionClickedAt!,
    ).toBeGreaterThanOrEqual(40);
    expect(
      events.some(
        (message) =>
          message.includes('Japanese caption option') ||
          message.includes('not selected'),
      ),
    ).toBe(true);
    expect(events).not.toContain('Caption language set to 日本語.');
  });
});

type ChatPanelState = {
  expanded: boolean;
  ticksSinceOpen: number;
  buttonClicks: number;
  typed: string | null;
  posted: string[];
  stateReadFails?: boolean;
  inputForm?: 'iframe' | 'main';
  mainTextareaVisible?: boolean;
  waitingNoticeVisible?: boolean;
  waitingNoticeUsed?: number;
  frameUrls?: string[];
};

const CHAT_BUTTON_SELECTOR =
  'button[aria-label*="Chat with everyone" i], button[aria-label*="全員とチャット"]';

class ChatPanelFakePage {
  constructor(readonly chat: ChatPanelState) {}

  private tick = (): void => {
    if (this.chat.expanded) {
      this.chat.ticksSinceOpen += 1;
    }
  };

  private frameReady = (): boolean =>
    (this.chat.inputForm ?? 'iframe') === 'iframe' &&
    this.chat.expanded &&
    this.chat.ticksSinceOpen >= 2;

  waitForTimeout = async (): Promise<void> => this.tick();

  locator = (selector: string) => {
    const chat = this.chat;
    if (selector === CHAT_BUTTON_SELECTOR) {
      const button = {
        first: () => button,
        getAttribute: async (name: string): Promise<string | null> => {
          if (chat.stateReadFails) {
            throw new Error('getAttribute: element detached');
          }
          return name === 'aria-expanded' ? String(chat.expanded) : null;
        },
        click: async (): Promise<void> => {
          chat.buttonClicks += 1;
          chat.expanded = !chat.expanded;
          chat.ticksSinceOpen = 0;
        },
      };
      return button;
    }
    if (selector.includes('textarea')) {
      if (
        !selector.includes('メッセージを送信') &&
        !selector.includes('Send a message')
      ) {
        chat.waitingNoticeUsed = (chat.waitingNoticeUsed ?? 0) + 1;
      }
      const textarea = {
        first: () => textarea,
        isVisible: async (): Promise<boolean> =>
          Boolean(chat.mainTextareaVisible && chat.expanded),
        waitFor: async (): Promise<void> => {
          if (!(chat.mainTextareaVisible && chat.expanded)) {
            throw new Error('locator.waitFor: Timeout exceeded');
          }
        },
        fill: async (text: string): Promise<void> => {
          chat.typed = text;
        },
        inputValue: async (): Promise<string> => chat.typed ?? '',
        press: async (): Promise<void> => {
          if (
            !(chat.mainTextareaVisible && chat.expanded) ||
            chat.typed === null
          ) {
            throw new Error('Enter pressed while the textarea is not usable');
          }
          chat.posted.push(chat.typed);
          chat.typed = '';
        },
      };
      return textarea;
    }
    const messages = {
      evaluateAll: async (_fn: unknown, sentText: string): Promise<boolean> =>
        chat.posted.includes(sentText),
    };
    if (selector.includes('body') || selector.includes('[role="textbox"]')) {
      return messages;
    }
    throw new Error(`Unexpected page locator: ${selector}`);
  };

  frames = (): Array<{ url: () => string }> =>
    (this.chat.frameUrls ?? []).map((url) => ({ url: () => url }));

  screenshot = async (): Promise<void> => undefined;

  frameLocator = (selector: string) => {
    if (!selector.startsWith('iframe[src^="https://chat.google.com/"]')) {
      throw new Error(`Unexpected frame selector: ${selector}`);
    }
    const tick = this.tick;
    const frameReady = this.frameReady;
    const chat = this.chat;
    return {
      locator: (inner: string) => {
        if (inner === '*') {
          return {
            evaluateAll: async (_fn: unknown, sentText: string) =>
              chat.posted.includes(sentText),
          };
        }
        const box = {
          first: () => box,
          isVisible: async (): Promise<boolean> =>
            (chat.inputForm ?? 'iframe') === 'iframe' && frameReady(),
          waitFor: async (): Promise<void> => {
            for (let attempt = 0; attempt < 5 && !frameReady(); attempt += 1) {
              tick();
            }
            if (!frameReady()) {
              throw new Error('locator.waitFor: Timeout exceeded');
            }
          },
          fill: async (text: string): Promise<void> => {
            chat.typed = text;
          },
          innerText: async (): Promise<string> => chat.typed ?? '',
          press: async (): Promise<void> => {
            if (!frameReady() || chat.typed === null) {
              throw new Error('Enter pressed while the textbox is not usable');
            }
            chat.posted.push(chat.typed);
          },
        };
        return box;
      },
    };
  };
}

describe('PlaywrightMeetSessionRepository chat notice', () => {
  const cases: {
    name: string;
    initial: Pick<ChatPanelState, 'expanded' | 'ticksSinceOpen'>;
    expectedButtonClicks: number;
    expectedExpandedAfter: boolean;
  }[] = [
    {
      name: 'opens a closed chat panel, posts, and closes it again',
      initial: { expanded: false, ticksSinceOpen: 0 },
      expectedButtonClicks: 2,
      expectedExpandedAfter: false,
    },
    {
      name: 'does not toggle a chat panel that is already expanded while its frame still loads',
      initial: { expanded: true, ticksSinceOpen: 0 },
      expectedButtonClicks: 0,
      expectedExpandedAfter: true,
    },
  ];

  it.each(cases)(
    '$name',
    async ({ initial, expectedButtonClicks, expectedExpandedAfter }) => {
      const chat: ChatPanelState = {
        ...initial,
        buttonClicks: 0,
        typed: null,
        posted: [],
      };
      const repository = new PlaywrightMeetSessionRepository(
        { writeLine: () => undefined, event: () => undefined },
        { generate: () => '' },
        { read: () => null },
        { headful: false, screenshotDir: '/tmp' },
      );
      (repository as unknown as { page: Page }).page = new ChatPanelFakePage(
        chat,
      ) as unknown as Page;

      const result = await repository.postChatMessage('notice text');

      expect(result).toBe('posted');
      expect(chat.posted).toEqual(['notice text']);
      expect(chat.buttonClicks).toBe(expectedButtonClicks);
      expect(chat.expanded).toBe(expectedExpandedAfter);
    },
  );

  it('propagates a failure to read the chat button state instead of clicking', async () => {
    const chat: ChatPanelState = {
      expanded: false,
      ticksSinceOpen: 0,
      buttonClicks: 0,
      typed: null,
      posted: [],
      stateReadFails: true,
    };
    const repository = new PlaywrightMeetSessionRepository(
      { writeLine: () => undefined, event: () => undefined },
      { generate: () => '' },
      { read: () => null },
      { headful: false, screenshotDir: '/tmp' },
    );
    (repository as unknown as { page: Page }).page = new ChatPanelFakePage(
      chat,
    ) as unknown as Page;

    await expect(repository.postChatMessage('notice text')).rejects.toThrow(
      'getAttribute: element detached',
    );
    expect(chat.buttonClicks).toBe(0);
    expect(chat.posted).toEqual([]);
  });

  it.each([
    {
      name: 'opens and closes the panel for a main-frame textarea',
      expanded: false,
      expectedButtonClicks: 2,
      expectedExpanded: false,
    },
    {
      name: 'keeps an already-open main-frame chat panel open',
      expanded: true,
      expectedButtonClicks: 0,
      expectedExpanded: true,
    },
  ])('$name', async ({ expanded, expectedButtonClicks, expectedExpanded }) => {
    const chat: ChatPanelState = {
      expanded,
      ticksSinceOpen: 0,
      buttonClicks: 0,
      typed: null,
      posted: [],
      inputForm: 'main',
      mainTextareaVisible: true,
    };
    const repository = new PlaywrightMeetSessionRepository(
      { writeLine: () => undefined, event: () => undefined },
      { generate: () => '' },
      { read: () => null },
      { headful: false, screenshotDir: '/tmp' },
    );
    (repository as unknown as { page: Page }).page = new ChatPanelFakePage(
      chat,
    ) as unknown as Page;

    await expect(
      repository.postChatMessage('legacy chat notice'),
    ).resolves.toBe('posted');

    expect(chat.posted).toEqual(['legacy chat notice']);
    expect(chat.buttonClicks).toBe(expectedButtonClicks);
    expect(chat.expanded).toBe(expectedExpanded);
  });

  it('does not use the waiting-room chat notice textarea as the input', async () => {
    const chat: ChatPanelState = {
      expanded: false,
      ticksSinceOpen: 0,
      buttonClicks: 0,
      typed: null,
      posted: [],
      inputForm: 'main',
      mainTextareaVisible: true,
      waitingNoticeVisible: true,
    };
    const repository = new PlaywrightMeetSessionRepository(
      { writeLine: () => undefined, event: () => undefined },
      { generate: () => '' },
      { read: () => null },
      { headful: false, screenshotDir: '/tmp' },
    );
    (repository as unknown as { page: Page }).page = new ChatPanelFakePage(
      chat,
    ) as unknown as Page;

    await expect(repository.postChatMessage('after admission')).resolves.toBe(
      'posted',
    );

    expect(chat.waitingNoticeUsed ?? 0).toBe(0);
    expect(chat.posted).toEqual(['after admission']);
  });

  it('includes chat diagnostics when no chat input appears', async () => {
    const chat: ChatPanelState = {
      expanded: false,
      ticksSinceOpen: 0,
      buttonClicks: 0,
      typed: null,
      posted: [],
      inputForm: 'main',
      mainTextareaVisible: false,
      frameUrls: ['https://meet.google.com/abc-defg-hij'],
    };
    const repository = new PlaywrightMeetSessionRepository(
      { writeLine: () => undefined, event: () => undefined },
      { generate: () => '' },
      { read: () => null },
      { headful: false, screenshotDir: '/tmp' },
    );
    (repository as unknown as { page: Page }).page = new ChatPanelFakePage(
      chat,
    ) as unknown as Page;

    await expect(
      repository.postChatMessage('diagnostic notice'),
    ).rejects.toThrow(
      /https:\/\/meet\.google\.com\/abc-defg-hij.*Chat with everyone.*aria-expanded.*textbox.*textarea/i,
    );
  });
});

type AdmissionState = {
  leaveCallVisible: boolean;
  chatVisible: boolean;
  meetingDetailsVisible: boolean;
  leaveCallLabel: string;
  chatLabel: string;
  meetingDetailsLabel: string;
};

class AdmissionFakePage {
  constructor(readonly state: AdmissionState) {}

  locator = (selector: string) => {
    const isMeetingDetailsSelector =
      selector.includes('ミーティングの詳細') ||
      selector.includes('Meeting details');
    const isLeaveCallSelector =
      selector.includes('通話から退出') || selector.includes('Leave call');
    const isChatSelector =
      selector.includes('全員とチャット') ||
      selector.includes('Chat with everyone');
    const locator = {
      first: () => locator,
      isVisible: async (): Promise<boolean> => {
        const leaveCallLabelMatches = selector.includes(
          this.state.leaveCallLabel,
        );
        const chatLabelMatches = selector.includes(this.state.chatLabel);
        const meetingDetailsLabelMatches = selector.includes(
          this.state.meetingDetailsLabel,
        );
        if (isMeetingDetailsSelector && isLeaveCallSelector) {
          return (
            leaveCallLabelMatches &&
            meetingDetailsLabelMatches &&
            this.state.leaveCallVisible &&
            this.state.meetingDetailsVisible
          );
        }
        if (isMeetingDetailsSelector) {
          return meetingDetailsLabelMatches && this.state.meetingDetailsVisible;
        }
        if (isLeaveCallSelector) {
          return leaveCallLabelMatches && this.state.leaveCallVisible;
        }
        if (isChatSelector) return chatLabelMatches && this.state.chatVisible;
        return false;
      },
    };
    return locator;
  };

  waitForTimeout = async (): Promise<void> => undefined;

  screenshot = async (): Promise<void> => undefined;
}

describe('PlaywrightMeetSessionRepository admission', () => {
  it.each([
    {
      name: 'stays in the waiting room with Japanese controls',
      state: {
        leaveCallVisible: true,
        chatVisible: true,
        meetingDetailsVisible: false,
        leaveCallLabel: '通話から退出',
        chatLabel: '全員とチャット',
        meetingDetailsLabel: 'ミーティングの詳細',
      },
      expected: false,
    },
    {
      name: 'stays in the waiting room with English controls',
      state: {
        leaveCallVisible: true,
        chatVisible: true,
        meetingDetailsVisible: false,
        leaveCallLabel: 'Leave call',
        chatLabel: 'Chat with everyone',
        meetingDetailsLabel: 'Meeting details',
      },
      expected: false,
    },
    {
      name: 'admits only after Japanese meeting details appears',
      state: {
        leaveCallVisible: true,
        chatVisible: true,
        meetingDetailsVisible: true,
        leaveCallLabel: '通話から退出',
        chatLabel: '全員とチャット',
        meetingDetailsLabel: 'ミーティングの詳細',
      },
      expected: true,
    },
  ])('$name', async ({ state, expected }) => {
    const repository = new PlaywrightMeetSessionRepository(
      { writeLine: () => undefined, event: () => undefined },
      { generate: () => '' },
      { read: () => null },
      { headful: false, screenshotDir: '/tmp' },
    );
    (repository as unknown as { page: Page }).page = new AdmissionFakePage(
      state,
    ) as unknown as Page;

    await expect(repository.waitForAdmission(10)).resolves.toBe(expected);
  });
});

describe('CDP tab launch and sign-in navigation contract', () => {
  it('ends sign-in readiness navigation once the destination is committed', async () => {
    const state: FakePageState = {
      url: 'https://myaccount.google.com/',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
    };
    const page = new FakePage(state);
    const repository = createRepository(page, { generate: () => '654321' });
    await repository.signInIfNeeded({
      email: 'account@example.com',
      password: null,
      totpSecret: null,
    });
    expect(state.gotoOptions).toEqual({
      waitUntil: 'commit',
      timeout: 60000,
    });
  });

  it('does not type credentials into attached Chrome when the settled account URL is signed out', async () => {
    const state: FakePageState = {
      url: '',
      gotoResultUrl: 'https://www.google.com/account/about/',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      emailVisible: true,
    };
    const events: string[] = [];
    const repository = createRepository(
      new FakePage(state),
      { generate: () => '654321' },
      { writeLine: () => undefined, event: (message) => events.push(message) },
      undefined,
      { chromeCdpEndpoint: 'http://127.0.0.1:9222' },
    );

    const result = await repository.signInIfNeeded({
      email: 'account@example.com',
      password: 'password',
      totpSecret: 'totp-secret',
    });

    expect(String(result)).toBe('not-signed-in');
    expect(state.emailFilled).toBeNull();
    expect(state.passwordFilled).toBeNull();
    expect(events.join('\n')).toContain('not signed in');
  });

  const signInFormPaths = [
    '/v3/signin/identifier',
    '/v3/signin/accountchooser',
    '/v3/signin/confirmidentifier',
    '/v3/signin/challenge/password',
  ];

  it.each(signInFormPaths)(
    'reports a settled sign-in form page as signed out within 3500 ms: %s',
    async (path) => {
      const state: FakePageState = {
        url: '',
        gotoResultUrl: `https://accounts.google.com${path}`,
        emailFilled: null,
        passwordFilled: null,
        totpFilled: null,
        clickedLabels: [],
        passwordSubmitted: false,
        tryAnotherWaySelected: false,
        authenticatorSelected: false,
        waitForTimeoutCalls: [],
      };
      const repository = createRepository(
        new FakePage(state),
        { generate: () => '654321' },
        undefined,
        undefined,
        { chromeCdpEndpoint: 'http://127.0.0.1:9222' },
      );

      const result = await repository.signInIfNeeded({
        email: 'account@example.com',
        password: 'password',
        totpSecret: 'totp-secret',
      });

      expect(result).toBe('not-signed-in');
      expect(state.emailFilled).toBeNull();
      expect(state.passwordFilled).toBeNull();
      expect(state.waitedForTimeoutMs).toBeLessThanOrEqual(3500);
    },
  );

  it('recognizes a sign-in form redirect to the account page without typing', async () => {
    const state: FakePageState = {
      url: '',
      gotoResultUrl: 'https://accounts.google.com/v3/signin/identifier',
      slowRedirectAfterMs: 2000,
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      waitForTimeoutCalls: [],
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });

    const result = await repository.signInIfNeeded({
      email: 'account@example.com',
      password: 'password',
      totpSecret: 'totp-secret',
    });

    expect(result).toBe('already-signed-in');
    expect(state.emailFilled).toBeNull();
    expect(state.passwordFilled).toBeNull();
    expect(state.waitedForTimeoutMs).toBeLessThanOrEqual(3500);
  });

  it('waits through a signed-in redirect of more than ten seconds in attached Chrome', async () => {
    const state: FakePageState = {
      url: '',
      gotoResultUrl: 'https://accounts.google.com/CheckCookie',
      slowRedirectAfterMs: 12000,
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
    };
    const repository = createRepository(
      new FakePage(state),
      { generate: () => '654321' },
      undefined,
      undefined,
      { chromeCdpEndpoint: 'http://127.0.0.1:9222' },
    );

    await expect(
      repository.signInIfNeeded({
        email: 'account@example.com',
        password: null,
        totpSecret: null,
      }),
    ).resolves.toBe('already-signed-in');
  });

  it('keeps the launched-Chrome credential flow after a signed-in account redirect', async () => {
    const state: FakePageState = {
      url: '',
      gotoResultUrl: 'https://myaccount.google.com/',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });
    await expect(
      repository.signInIfNeeded({
        email: 'account@example.com',
        password: 'password',
        totpSecret: null,
      }),
    ).resolves.toBe('already-signed-in');
    expect(state.emailFilled).toBeNull();
  });

  it('waits through a slow signed-in redirect before filling the email field', async () => {
    const state: FakePageState = {
      url: 'https://accounts.google.com/signin',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      emailVisible: false,
      emailFillError: true,
      slowRedirectAfterMs: 10000,
      waitForTimeoutCalls: [],
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });

    await expect(
      repository.signInIfNeeded({
        email: 'account@example.com',
        password: null,
        totpSecret: null,
      }),
    ).resolves.toBe('already-signed-in');
    expect(state.waitedForTimeoutMs).toBeGreaterThanOrEqual(10000);
  });

  it('creates a new-window meeting page, installs routing, reuses the connection, and closes only that page', async () => {
    const page = new FakePage({
      url: '',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
    });
    const targetIds = ['meeting-target-1', 'meeting-target-2'];
    let targetIndex = 0;
    const browserSession = {
      send: jest.fn(async (method: string, parameters: unknown) => {
        expect(method).toBe('Target.createTarget');
        expect(parameters).toEqual({ url: 'about:blank', newWindow: true });
        return { targetId: targetIds[targetIndex] };
      }),
      detach: jest.fn(async () => undefined),
    };
    const pageSession = {
      send: jest.fn(async (method: string) => {
        expect(method).toBe('Target.getTargetInfo');
        return { targetInfo: { targetId: targetIds[targetIndex] } };
      }),
      detach: jest.fn(async () => undefined),
    };
    const context = {
      pages: jest.fn(() => [page]),
      newCDPSession: jest.fn(async () => pageSession),
    };
    const browser = {
      contexts: jest.fn(() => [context]),
      close: jest.fn(),
      isConnected: jest.fn(() => true),
      newBrowserCDPSession: jest.fn(async () => browserSession),
    };
    const connect = jest
      .spyOn(chromium, 'connectOverCDP')
      .mockResolvedValue(browser as never);
    const repository = new PlaywrightMeetSessionRepository(
      { writeLine: () => undefined, event: () => undefined },
      { generate: () => '654321' },
      { read: () => null },
      {
        headful: false,
        screenshotDir: '/tmp',
        chromeCdpEndpoint: 'http://127.0.0.1:9222',
      },
    );
    const installAudioRouting = jest
      .spyOn(
        repository as unknown as {
          installAudioRouting: (page: Page) => Promise<void>;
        },
        'installAudioRouting',
      )
      .mockResolvedValue(undefined);
    await repository.launch('/unused', null);
    await repository.launch('/unused', null);
    expect(connect).toHaveBeenCalledWith('http://127.0.0.1:9222');
    expect(connect).toHaveBeenCalledTimes(1);
    expect(browser.newBrowserCDPSession).toHaveBeenCalledTimes(1);
    expect(browserSession.send).toHaveBeenCalledTimes(1);
    expect(installAudioRouting).toHaveBeenCalledWith(page);
    await repository.close();
    expect(page.state.closeCalls).toBe(1);
    expect(browser.close).not.toHaveBeenCalled();
    targetIndex = 1;
    await repository.launch('/unused', null);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(browser.newBrowserCDPSession).toHaveBeenCalledTimes(2);
    connect.mockRestore();
  });

  it('does not close the user Chrome context when opening the meeting window fails in attach mode', async () => {
    const context = {
      pages: jest.fn(() => []),
      close: jest.fn(),
    };
    const browserSession = {
      send: jest.fn().mockRejectedValue(new Error('Target creation failed')),
    };
    const browser = {
      contexts: jest.fn(() => [context]),
      isConnected: jest.fn(() => true),
      newBrowserCDPSession: jest.fn(async () => browserSession),
    };
    const connect = jest
      .spyOn(chromium, 'connectOverCDP')
      .mockResolvedValue(browser as never);
    const repository = new PlaywrightMeetSessionRepository(
      { writeLine: () => undefined, event: () => undefined },
      { generate: () => '654321' },
      { read: () => null },
      {
        headful: false,
        screenshotDir: '/tmp',
        chromeCdpEndpoint: 'http://127.0.0.1:9222',
      },
    );

    await expect(repository.launch('/unused', null)).rejects.toThrow(
      'Target creation failed',
    );
    await repository.close();

    expect(context.close).not.toHaveBeenCalled();
    connect.mockRestore();
  });
});

type CaptionTogglePageOptions = {
  toggleLabel: string | null;
  regionVisibleInitially: boolean;
  regionAppearsAfterClickMs: number | null;
  regionAppearsAfterKeyMs: number | null;
};

class CaptionTogglePage {
  readonly pressedKeys: string[] = [];
  readonly clickedSelectors: string[] = [];
  readonly waitForSelectors: string[] = [];
  private regionVisible: boolean;

  constructor(private readonly options: CaptionTogglePageOptions) {
    this.regionVisible = options.regionVisibleInitially;
  }

  keyboard = {
    press: async (key: string): Promise<void> => {
      this.pressedKeys.push(key);
      if (key === 'c') {
        this.showRegionAfter(this.options.regionAppearsAfterKeyMs);
      }
    },
  };

  locator = (selector: string): CaptionToggleLocator =>
    new CaptionToggleLocator(this, selector);

  isVisible = (selector: string): boolean => {
    if (selector.includes('aria-label="')) {
      return this.regionVisible;
    }
    return (
      this.options.toggleLabel !== null &&
      selector.includes(`"${this.options.toggleLabel}"`)
    );
  };

  click = (selector: string): void => {
    this.clickedSelectors.push(selector);
    this.showRegionAfter(this.options.regionAppearsAfterClickMs);
  };

  private showRegionAfter = (delayMs: number | null): void => {
    if (delayMs === null) {
      return;
    }
    setTimeout(() => {
      this.regionVisible = true;
    }, delayMs);
  };
}

class CaptionToggleLocator {
  constructor(
    private readonly page: CaptionTogglePage,
    private readonly selector: string,
  ) {}

  first = (): CaptionToggleLocator => this;

  count = async (): Promise<number> =>
    this.page.isVisible(this.selector) ? 1 : 0;

  isVisible = async (): Promise<boolean> => this.page.isVisible(this.selector);

  waitFor = async (): Promise<void> => {
    this.page.waitForSelectors.push(this.selector);
    if (!this.page.isVisible(this.selector)) {
      throw new Error(`Not visible: ${this.selector}`);
    }
  };

  click = async (): Promise<void> => {
    if (!this.page.isVisible(this.selector)) {
      throw new Error(`Not visible: ${this.selector}`);
    }
    this.page.click(this.selector);
  };
}

describe('PlaywrightMeetSessionRepository caption enabling timing', () => {
  it('does not wait for absent caption labels before using the keyboard shortcut', async () => {
    const page = new CaptionTogglePage({
      toggleLabel: null,
      regionVisibleInitially: false,
      regionAppearsAfterClickMs: null,
      regionAppearsAfterKeyMs: 0,
    });
    const events: string[] = [];
    const repository = createRepository(
      page as unknown as FakePage,
      { generate: () => '654321' },
      {
        writeLine: () => undefined,
        event: (message) => events.push(message),
      },
    );

    await repository.enableJapaneseCaptions();

    expect(page.waitForSelectors).toEqual([]);
    expect(page.pressedKeys).toEqual(['Escape', 'c']);
    expect(events).toEqual(['Captions enabled via keyboard shortcut "c".']);
  });

  it('does not press c when a caption toggle makes the region appear', async () => {
    const page = new CaptionTogglePage({
      toggleLabel: 'Captions',
      regionVisibleInitially: false,
      regionAppearsAfterClickMs: 800,
      regionAppearsAfterKeyMs: null,
    });
    const events: string[] = [];
    const repository = createRepository(
      page as unknown as FakePage,
      { generate: () => '654321' },
      {
        writeLine: () => undefined,
        event: (message) => events.push(message),
      },
    );

    await repository.enableJapaneseCaptions();

    expect(page.clickedSelectors).toHaveLength(1);
    expect(page.pressedKeys).toEqual([]);
    expect(events).toEqual(['Captions enabled via "Captions".']);
  });

  it('does not press c when the caption region is already present', async () => {
    const page = new CaptionTogglePage({
      toggleLabel: 'Captions',
      regionVisibleInitially: true,
      regionAppearsAfterClickMs: null,
      regionAppearsAfterKeyMs: null,
    });
    const repository = createRepository(page as unknown as FakePage, {
      generate: () => '654321',
    });

    await repository.enableJapaneseCaptions();

    expect(page.pressedKeys).toEqual([]);
    expect(page.clickedSelectors).toEqual([]);
  });

  it('reports the keyboard shortcut as enabled when the region appears 800 ms after c', async () => {
    const page = new CaptionTogglePage({
      toggleLabel: null,
      regionVisibleInitially: false,
      regionAppearsAfterClickMs: null,
      regionAppearsAfterKeyMs: 800,
    });
    const events: string[] = [];
    const repository = createRepository(
      page as unknown as FakePage,
      { generate: () => '654321' },
      {
        writeLine: () => undefined,
        event: (message) => events.push(message),
      },
    );

    await repository.enableJapaneseCaptions();

    expect(page.pressedKeys).toEqual(['Escape', 'c']);
    expect(events).toEqual(['Captions enabled via keyboard shortcut "c".']);
  });
});

describe('PlaywrightMeetSessionRepository unfinalized caption reads', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('returns growing rows immediately without waiting for the poll', async () => {
    const state: FakePageState = {
      url: 'https://meet.google.com/abc-defg-hij',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      captionRows: [{ speaker: 'Guest', text: 'はい' }],
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });
    await repository.observeCaptions(() => undefined);
    const reader = repository as unknown as {
      readUnfinalizedCaptionRows: (
        changedSinceMs: number,
      ) => Promise<{ speaker: string | null; text: string }[]>;
    };
    expect(typeof reader.readUnfinalizedCaptionRows).toBe('function');

    await expect(reader.readUnfinalizedCaptionRows(0)).resolves.toEqual([
      { speaker: 'Guest', text: 'はい' },
    ]);
  });

  it('delivers a line finalized by an on-demand read exactly once', async () => {
    const lines: { speaker: string | null; text: string }[] = [];
    const state: FakePageState = {
      url: 'https://meet.google.com/abc-defg-hij',
      emailFilled: null,
      passwordFilled: null,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      captionRows: [{ speaker: 'Guest', text: 'はい' }],
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });
    await repository.observeCaptions((line) => lines.push(line));
    const reader = repository as unknown as {
      readUnfinalizedCaptionRows: (
        changedSinceMs: number,
      ) => Promise<{ speaker: string | null; text: string }[]>;
    };
    expect(typeof reader.readUnfinalizedCaptionRows).toBe('function');
    await reader.readUnfinalizedCaptionRows(0);
    await jest.advanceTimersByTimeAsync(899);
    expect(lines).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    await reader.readUnfinalizedCaptionRows(0);
    expect(lines).toMatchObject([{ speaker: 'Guest', text: 'はい' }]);
    await reader.readUnfinalizedCaptionRows(0);
    await jest.advanceTimersByTimeAsync(1200);

    expect(lines).toMatchObject([{ speaker: 'Guest', text: 'はい' }]);
  });

  it('returns an empty result for a failing on-demand read without stopping extraction', async () => {
    const lines: { speaker: string | null; text: string }[] = [];
    const state: FakePageState = {
      url: 'https://meet.google.com/abc-defg-hij',
      emailFilled: null,
      passwordFilled: null,
      totpFilled: null,
      clickedLabels: [],
      passwordSubmitted: false,
      tryAnotherWaySelected: false,
      authenticatorSelected: false,
      captionRows: [{ speaker: 'Guest', text: 'はい' }],
      captionEvaluationError: new Error('caption read failed'),
    };
    const repository = createRepository(new FakePage(state), {
      generate: () => '654321',
    });
    await repository.observeCaptions((line) => lines.push(line));
    const reader = repository as unknown as {
      readUnfinalizedCaptionRows: (
        changedSinceMs: number,
      ) => Promise<{ speaker: string | null; text: string }[]>;
    };
    expect(typeof reader.readUnfinalizedCaptionRows).toBe('function');

    await expect(reader.readUnfinalizedCaptionRows(0)).resolves.toEqual([]);
    await expect(reader.readUnfinalizedCaptionRows(0)).resolves.toEqual([]);
    await expect(reader.readUnfinalizedCaptionRows(0)).resolves.toEqual([]);
    state.captionEvaluationError = undefined;
    await jest.advanceTimersByTimeAsync(1600);
    expect(
      (repository as unknown as { captionExtractionStopped: boolean })
        .captionExtractionStopped,
    ).toBe(false);
    expect(lines).toMatchObject([{ speaker: 'Guest', text: 'はい' }]);
  });
});
