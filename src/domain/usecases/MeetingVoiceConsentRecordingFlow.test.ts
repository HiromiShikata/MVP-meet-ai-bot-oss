import { GoogleCredential } from '../entities/GoogleCredential';
import { MeetAccount } from '../entities/MeetAccount';
import { MeetControlsState } from '../entities/MeetControlsState';
import { MeetingSessionConfig } from '../entities/MeetingSessionConfig';
import { TranscriptLine } from '../entities/TranscriptLine';
import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { VoiceSpeech } from '../entities/VoiceSpeech';
import { GoogleCredentialRepository } from './adapter-interfaces/GoogleCredentialRepository';
import {
  MeetSessionRepository,
  MeetSignInResult,
} from './adapter-interfaces/MeetSessionRepository';
import { TranscriptRepository } from './adapter-interfaces/TranscriptRepository';
import {
  VoiceAssistantSessionRepository,
  VoiceConsentReplyEvent,
  VoiceUtterance,
} from './adapter-interfaces/VoiceAssistantSessionRepository';
import { MeetJoinDecideUseCase } from './MeetJoinDecideUseCase';
import { MeetingJoinAndTranscribeUseCase } from './MeetingJoinAndTranscribeUseCase';
import {
  RECORDING_CONSENT_QUESTION,
  VoiceConsentSessionRunUseCase,
} from './VoiceConsentSessionRunUseCase';

const account: MeetAccount = {
  key: 'example-b',
  email: 'bot-login',
  profileDir: '/profile',
  profileDirectoryName: null,
  requireExistingDeviceDefault: false,
  credentialDir: null,
  voiceConsentEnabled: true,
};

const facilitator: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'Test Company',
  meetingStartAtMs: 0,
  meetingEndAtMs: 100,
  greetingText: '',
  closingText: '本日はありがとうございました。',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: [],
  externalSpeakerNames: ['Guest'],
};

class FlowMeetSession implements MeetSessionRepository {
  readonly events: string[];
  captionListener: ((line: TranscriptLine) => void) | null = null;
  disableCameraCount = 0;

  constructor(events: string[]) {
    this.events = events;
  }

  launch = async (): Promise<void> => undefined;
  signInIfNeeded = async (): Promise<MeetSignInResult> => 'already-signed-in';
  gotoPreJoin = async (): Promise<void> => {
    this.events.push('join');
  };
  disableMicAndCamera = async (): Promise<void> => undefined;
  disableCamera = async (): Promise<void> => {
    this.disableCameraCount += 1;
    this.events.push('disable-camera');
  };
  applyRecordingLayout = async (): Promise<void> => {
    this.events.push('layout');
  };
  detectJoinControls = async (): Promise<MeetControlsState> => ({
    existingDeviceJoinAvailable: false,
    loneJoinAvailable: false,
    plainJoinAvailable: true,
    askToJoinAvailable: false,
    otherParticipantCount: 1,
  });
  joinViaExistingDevice = async (): Promise<void> => undefined;
  joinViaLone = async (): Promise<void> => undefined;
  joinViaPlainButton = async (): Promise<void> => undefined;
  joinViaAskToJoin = async (): Promise<void> => undefined;
  waitForAdmission = async (): Promise<boolean> => true;
  postChatMessage = async (): Promise<'posted' | 'not-confirmed'> => 'posted';
  enableJapaneseCaptions = async (): Promise<void> => undefined;
  observeCaptions = async (
    listener: (line: TranscriptLine) => void,
  ): Promise<void> => {
    this.captionListener = listener;
    listener({ timestamp: '0', speaker: 'Guest', text: 'はい' });
  };
  isStillInCall = async (): Promise<boolean> => true;
  countOtherParticipants = async (): Promise<number | null> => 0;
  close = async (): Promise<void> => undefined;
}

class FlowVoiceSession implements VoiceAssistantSessionRepository {
  readonly events: string[];
  replies: (VoiceConsentReplyEvent | null)[];
  utteranceListener: ((event: VoiceUtterance) => void) | null = null;
  speechListener: ((speech: VoiceSpeech) => void) | null = null;

  constructor(events: string[], replies: VoiceConsentReplyEvent[]) {
    this.events = events;
    this.replies = replies;
  }

  open = async (): Promise<void> => undefined;
  speak = async (text: string): Promise<void> => {
    this.events.push(`speak:${text}`);
  };
  emptyReplyCount = 0;
  waitForConsentReply = async (): Promise<VoiceConsentReplyEvent | null> => {
    const reply = this.replies.shift() ?? null;
    if (reply === null) this.emptyReplyCount += 1;
    if (this.emptyReplyCount > 100)
      throw new Error('consent was still unanswered after 100 empty replies');
    return reply;
  };
  startReAsk = (): void => undefined;
  participantSpokeSinceReAskStarted = (): boolean => false;
  listenForUtterances = (listener: (event: VoiceUtterance) => void): void => {
    this.utteranceListener = listener;
  };
  listenForSpeechActivity = (): void => undefined;
  listenForSpeech = (listener: (speech: VoiceSpeech) => void): void => {
    this.speechListener = listener;
  };
  billedSeconds = (): number => 0;
  closed = false;
  isClosed = (): boolean => this.closed;
  close = async (): Promise<void> => {
    this.closed = true;
    this.events.push('voice-close');
  };
  beginExclusiveSpeech = (): void => undefined;
  endExclusiveSpeech = (): void => undefined;
  appendInstructions = (): void => undefined;
  emitParticipantUtterance = (utterance: string): void => {
    this.utteranceListener?.({ utterance, reply: 'unclear' });
  };
}

const credentialRepository: GoogleCredentialRepository = {
  get: async (): Promise<GoogleCredential> => ({
    email: account.email,
    password: null,
    totpSecret: null,
  }),
};

const transcriptRepository: TranscriptRepository = {
  writeLine: (): void => undefined,
  event: (): void => undefined,
};

const config = (): MeetingSessionConfig => ({
  meetUrl: 'https://meet.google.com/abc-defg-hij',
  account,
  requireExistingDevice: false,
  maxDurationMs: 0,
  admissionTimeoutMs: 1000,
  recording: {
    outputFilePath: '/recording.mp4',
    aloneStopMs: 60000,
    hardStopAtMs: null,
  },
  chatMessage: null,
});

const boundedSleep = (): (() => Promise<void>) => {
  let sleepCalls = 0;
  return async (): Promise<void> => {
    sleepCalls += 1;
    if (sleepCalls > 100) throw new Error('fake clock exceeded 100 sleeps');
  };
};

describe('MeetingJoinAndTranscribeUseCase voice consent recording flow', () => {
  it('starts the greeting without waiting for caption setup and asks the question after it finishes', async () => {
    const events: string[] = [];
    const meet = new FlowMeetSession(events);
    meet.observeCaptions = async (listener) => {
      events.push('caption-setup-start');
      await Promise.resolve();
      events.push('caption-setup-complete');
      listener({ timestamp: 't', speaker: 'Guest', text: 'はい' });
    };
    const voice = new FlowVoiceSession(events, [
      { reply: 'refused', utterance: 'いいえ', atMs: 1100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ]);
    const gate = new VoiceConsentSessionRunUseCase({
      session: voice,
      consentRecordRepository: { append: async (): Promise<void> => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: boundedSleep(),
      isStopped: () => false,
      log: (): void => undefined,
      facilitator: { ...facilitator, greetingText: 'こんにちは。' },
    });
    await new MeetingJoinAndTranscribeUseCase(
      meet,
      credentialRepository,
      transcriptRepository,
      new MeetJoinDecideUseCase(),
      null,
      undefined,
      gate,
    ).run({ config: config() });

    expect(events.indexOf('speak:こんにちは。')).toBeLessThan(
      events.indexOf('caption-setup-complete'),
    );
    expect(
      events.indexOf(`speak:${RECORDING_CONSENT_QUESTION}`),
    ).toBeGreaterThan(events.indexOf('caption-setup-complete'));
  });

  it('disables the Meet camera even when the facilitator has a bot image', async () => {
    const events: string[] = [];
    const meet = new FlowMeetSession(events);
    const gate = new VoiceConsentSessionRunUseCase({
      session: new FlowVoiceSession(events, [
        { reply: 'refused', utterance: 'はい', atMs: 1100 },
        { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
      ]),
      consentRecordRepository: { append: async (): Promise<void> => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: boundedSleep(),
      isStopped: () => false,
      log: (): void => undefined,
      facilitator: { ...facilitator, botImagePath: '/bot.png' },
    });
    const useCase = new MeetingJoinAndTranscribeUseCase(
      meet,
      credentialRepository,
      transcriptRepository,
      new MeetJoinDecideUseCase(),
      null,
      undefined,
      gate,
    );

    await useCase.run({ config: config() });

    expect(meet.disableCameraCount).toBe(1);
  });

  it.each([
    [
      'both consents allowed',
      [
        { reply: 'ok', utterance: 'はい', atMs: 1100 },
      ] as VoiceConsentReplyEvent[],
      'ありがとうございます。では開始させていただきます。',
    ],
    [
      'only transcription allowed',
      [
        { reply: 'refused', utterance: 'いいえ、録画は結構です', atMs: 1100 },
        { reply: 'ok', utterance: 'はい', atMs: 1200 },
      ] as VoiceConsentReplyEvent[],
      'ありがとうございます。では文字起こしだけ開始させていただきます。',
    ],
    [
      'both consents refused',
      [
        {
          reply: 'refused',
          utterance: 'いいえ、録画も文字起こしも結構です',
          atMs: 1100,
        },
        { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
      ] as VoiceConsentReplyEvent[],
      '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
    ],
  ])(
    'speaks the exact customer-ready reply for %s',
    async (_name, replies, expected) => {
      const events: string[] = [];
      let sleepCalls = 0;
      let stopped = false;
      const voice = new FlowVoiceSession(events, replies);
      const gate = new VoiceConsentSessionRunUseCase({
        session: voice,
        consentRecordRepository: {
          append: async (): Promise<void> => undefined,
        },
        costLimitUsd: 10,
        now: () => 1000,
        sleep: async (): Promise<void> => {
          sleepCalls += 1;
          if (sleepCalls > 100)
            throw new Error('fake clock exceeded 100 sleeps');
          stopped = true;
        },
        isStopped: () => stopped,
        log: (): void => undefined,
        facilitator,
      });
      for (const reply of replies) {
        gate.noteCaption({
          timestamp: 't',
          speaker: 'Guest',
          text: reply.utterance,
        });
      }

      await gate.requestRecordingConsent();

      expect(events).toContain(`speak:${expected}`);
    },
  );

  it('repeats the same consent question after an unclear answer', async () => {
    const events: string[] = [];
    let sleepCalls = 0;
    let stopped = false;
    const voice = new FlowVoiceSession(events, [
      { reply: 'unclear', utterance: 'わかりません', atMs: 1100 },
      { reply: 'unclear', utterance: 'まだわかりません', atMs: 1200 },
    ]);
    const gate = new VoiceConsentSessionRunUseCase({
      session: voice,
      consentRecordRepository: { append: async (): Promise<void> => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: async (): Promise<void> => {
        sleepCalls += 1;
        if (sleepCalls > 100) throw new Error('fake clock exceeded 100 sleeps');
        stopped = true;
      },
      isStopped: () => stopped,
      log: (): void => undefined,
      facilitator,
    });
    gate.noteCaption({ timestamp: 't', speaker: 'Guest', text: 'はい' });
    gate.noteCaption({
      timestamp: 't',
      speaker: 'Guest',
      text: 'わかりません',
    });
    gate.noteCaption({
      timestamp: 't',
      speaker: 'Guest',
      text: 'まだわかりません',
    });

    await gate.requestRecordingConsent();

    expect(
      events.filter((event) => event === `speak:${RECORDING_CONSENT_QUESTION}`),
    ).toHaveLength(2);
    expect(events).toContain(
      'speak:すみません、もう一度お伺いしてもよろしいでしょうか？',
    );
  });
});

class CaptionSetupMeetSession extends FlowMeetSession {
  enableError: Error | null = null;
  languageError: Error | null = null;

  override enableJapaneseCaptions = async (): Promise<void> => {
    if (this.enableError) throw this.enableError;
  };
  override observeCaptions = async (): Promise<void> => {
    this.events.push('observe-start');
  };
  setCaptionLanguageJapanese = async (): Promise<void> => {
    this.events.push('language');
    if (this.languageError) throw this.languageError;
  };
}

describe('MeetingJoinAndTranscribeUseCase caption setup and consent order', () => {
  const runJoin = async (input: {
    meet: FlowMeetSession;
    events: string[];
    transcriptEvents: string[];
    sleep: (milliseconds: number) => Promise<void>;
  }): Promise<{ outcome: string }> => {
    const voice = new FlowVoiceSession(input.events, [
      { reply: 'refused', utterance: 'いいえ', atMs: 1100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ]);
    const gate = new VoiceConsentSessionRunUseCase({
      session: voice,
      consentRecordRepository: { append: async (): Promise<void> => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: input.sleep,
      isStopped: () => false,
      log: (): void => undefined,
      facilitator,
    });
    const transcript: TranscriptRepository = {
      writeLine: (): void => undefined,
      event: (message: string): void => {
        input.transcriptEvents.push(message);
      },
    };
    return new MeetingJoinAndTranscribeUseCase(
      input.meet,
      credentialRepository,
      transcript,
      new MeetJoinDecideUseCase(),
      null,
      undefined,
      gate,
    ).run({ config: config() });
  };

  it('starts caption observation before setting the caption language', async () => {
    const events: string[] = [];
    const meet = new CaptionSetupMeetSession(events);

    await runJoin({
      meet,
      events,
      transcriptEvents: [],
      sleep: boundedSleep(),
    });

    expect(events).toContain('language');
    expect(events.indexOf('language')).toBeGreaterThan(
      events.indexOf('observe-start'),
    );
  });

  it('keeps the consent flow running when the caption language step fails', async () => {
    const events: string[] = [];
    const transcriptEvents: string[] = [];
    const meet = new CaptionSetupMeetSession(events);
    meet.languageError = new Error('language menu missing');

    const result = await runJoin({
      meet,
      events,
      transcriptEvents,
      sleep: boundedSleep(),
    });

    expect(events).toContain(`speak:${RECORDING_CONSENT_QUESTION}`);
    expect(transcriptEvents).toContain(
      'Caption language setup failed: language menu missing',
    );
    expect(result.outcome).toBe('recording-consent-not-granted');
  });

  it('asks the question at once when caption setup fails and writes its event', async () => {
    const events: string[] = [];
    const transcriptEvents: string[] = [];
    const meet = new CaptionSetupMeetSession(events);
    meet.enableError = new Error('caption button missing');
    const sleepsMs: number[] = [];

    await runJoin({
      meet,
      events,
      transcriptEvents,
      sleep: async (milliseconds: number): Promise<void> => {
        sleepsMs.push(milliseconds);
      },
    });

    expect(events).toContain(`speak:${RECORDING_CONSENT_QUESTION}`);
    expect(sleepsMs.reduce((total, ms) => total + ms, 0)).toBeLessThan(1000);
    expect(transcriptEvents).toContain(
      'Caption setup failed; asking the recording question without waiting.',
    );
  });
});
