import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { VoiceSpeech } from '../entities/VoiceSpeech';
import {
  VoiceAssistantSessionRepository,
  VoiceConsentReplyEvent,
  VoiceSpeechDelivery,
  VoiceUtterance,
} from './adapter-interfaces/VoiceAssistantSessionRepository';
import { VoiceConsentRecordRepository } from './adapter-interfaces/VoiceConsentRecordRepository';
import {
  RECORDING_CONSENT_QUESTION,
  TRANSCRIPTION_CONSENT_QUESTION,
  VoiceConsentSessionRunUseCase,
  isStopRecordingRequest,
} from './VoiceConsentSessionRunUseCase';

class FakeSession implements VoiceAssistantSessionRepository {
  opened: { instructions: string }[] = [];
  spoken: string[] = [];
  replies: (VoiceConsentReplyEvent | null)[] = [
    { reply: 'ok', utterance: 'はい', atMs: 1200 },
  ];
  closeCount = 0;
  billed = 0;
  listener: ((event: VoiceUtterance) => void) | null = null;
  speechListener: ((speech: VoiceSpeech) => void) | null = null;
  speechActivityListener: (() => void) | null = null;
  onSpeak: ((text: string) => void) | null = null;
  emptyReplyCount = 0;
  startReAsk = (): void => undefined;
  participantSpokeSinceReAskStarted = (): boolean => false;
  listenForUtterances = (handler: (event: VoiceUtterance) => void): void => {
    this.listener = handler;
  };
  listenForSpeechActivity = (handler: () => void): void => {
    this.speechActivityListener = handler;
  };
  listenForSpeech = (handler: (speech: VoiceSpeech) => void): void => {
    this.speechListener = handler;
  };
  open = async (input: { instructions: string }): Promise<void> => {
    this.opened.push(input);
  };
  yieldingSpoken: string[] = [];
  speak = async (
    text: string,
    delivery?: VoiceSpeechDelivery,
  ): Promise<void> => {
    if (delivery === 'unless-participant-answers')
      this.yieldingSpoken.push(text);
    this.onSpeak?.(text);
    this.spoken.push(text);
  };
  waitForConsentReply = async (): Promise<VoiceConsentReplyEvent | null> => {
    const reply = this.replies.shift() ?? null;
    if (reply === null && ++this.emptyReplyCount > 1000)
      throw new Error('waited for a consent reply that never comes');
    return reply;
  };
  billedSeconds = (): number => this.billed;
  close = async (): Promise<void> => {
    this.closeCount += 1;
  };
}

type CaptionFixture = { speaker: string | null; text: string };

const inertCostWatchSleep = async (milliseconds: number): Promise<void> => {
  void milliseconds;
};

type ParticipantDirectoryFake = {
  listOtherParticipantNames: () => Promise<string[]>;
  listActiveSpeakerNames: () => Promise<string[]>;
};

const run = (
  session: FakeSession,
  records: unknown[] = [],
  overrides: Partial<{
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    isStopped: () => boolean;
    costLimitUsd: number;
    onStopRequested: () => void;
    facilitator: FacilitatorConfig | null;
    captions: CaptionFixture[];
    log: (message: string) => void;
    recorder: {
      prepare?: () => Promise<void>;
      start: () => Promise<void>;
      recordingOriginAtMs?: () => number | null;
    };
    conversationRecorder: {
      noteCaption: (line: unknown) => void;
      noteSpeech: (speech: unknown) => void;
      noteRecordingStarted: (atMs: number) => void;
      clearCaption?: () => Promise<void>;
      grantConsent: () => Promise<void>;
      discard: () => Promise<void>;
      flush: () => Promise<void>;
    };
    participantDirectory: ParticipantDirectoryFake | null;
    recordAppend: (record: unknown) => Promise<void>;
  }> = {},
) => {
  let fakeNowMs = 1000;
  let sleepCallCount = 0;
  const useCase = new VoiceConsentSessionRunUseCase({
    session,
    consentRecordRepository: {
      append: async (record) => {
        records.push(record);
        await overrides.recordAppend?.(record);
      },
    } as VoiceConsentRecordRepository,
    costLimitUsd: overrides.costLimitUsd ?? 10,
    now: overrides.now ?? (() => fakeNowMs),
    sleep:
      overrides.sleep ??
      (async (milliseconds) => {
        if (++sleepCallCount > 100)
          throw new Error('default fake clock exceeded 100 sleeps');
        fakeNowMs += milliseconds;
      }),
    isStopped: overrides.isStopped ?? (() => sleepCallCount > 0),
    onStopRequested: overrides.onStopRequested,
    log: overrides.log ?? (() => undefined),
    facilitator: overrides.facilitator ?? {
      ...internalFacilitator,
      greetingText: '',
    },
    recorder: overrides.recorder,
    conversationRecorder: overrides.conversationRecorder,
    participantDirectory: overrides.participantDirectory,
  });
  for (const caption of overrides.captions ?? [
    { speaker: 'Guest Taro', text: 'はい' },
  ]) {
    useCase.noteCaption({ timestamp: 't', ...caption });
  }
  return useCase;
};

const guestAnswerCaption = {
  timestamp: 't',
  speaker: 'Guest Taro',
  text: 'はい',
};

const internalFacilitator: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'テスト株式会社',
  meetingStartAtMs: 0,
  meetingEndAtMs: 3600000,
  greetingText: 'こんにちは。',
  closingText: 'ありがとうございました。',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
  externalGuestCount: 1,
  internalGuestNames: [],
};

describe('VoiceConsentSessionRunUseCase', () => {
  it('speaks the transcription question before slow attribution and record writes finish', async () => {
    const releaseSlowWork: { current: (() => void) | null } = { current: null };
    const slowWork = new Promise<void>((resolve) => {
      releaseSlowWork.current = resolve;
    });
    const session = new FakeSession();
    let participantDirectoryCallCount = 0;
    let recordAppendCallCount = 0;
    session.replies = [
      { reply: 'refused', utterance: '録画は結構です', atMs: 1200 },
      { reply: 'ok', utterance: '文字起こしはお願いします', atMs: 1300 },
    ];
    const useCase = run(session, [], {
      participantDirectory: {
        listOtherParticipantNames: async () => {
          participantDirectoryCallCount += 1;
          if (participantDirectoryCallCount > 1) await slowWork;
          return ['Guest Taro'];
        },
        listActiveSpeakerNames: async () => [],
      },
      recordAppend: async () => {
        recordAppendCallCount += 1;
        if (recordAppendCallCount > 1) await slowWork;
      },
    });

    const consent = useCase.requestRecordingConsent();
    await new Promise((resolve) => setImmediate(resolve));
    expect(session.spoken).toContain(TRANSCRIPTION_CONSENT_QUESTION);
    const release = releaseSlowWork.current;
    if (release === null) throw new Error('slow work was not pending');
    release();
    await expect(consent).resolves.toBe('transcription-only');
  });

  it('reads participant names while the consent question is being spoken', async () => {
    const session = new FakeSession();
    let participantDirectoryRead = false;
    let directoryWasReadDuringQuestion = false;
    session.onSpeak = (text) => {
      if (text === RECORDING_CONSENT_QUESTION)
        directoryWasReadDuringQuestion = participantDirectoryRead;
    };
    const useCase = run(session, [], {
      participantDirectory: {
        listOtherParticipantNames: async () => {
          participantDirectoryRead = true;
          return ['Guest Taro'];
        },
        listActiveSpeakerNames: async () => [],
      },
    });

    await useCase.requestRecordingConsent();

    expect(directoryWasReadDuringQuestion).toBe(true);
  });

  it('opens, asks in Japanese for recording and transcription consent, and records the granted state', async () => {
    const session = new FakeSession();
    const records: unknown[] = [];
    const useCase = run(session, records);
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    expect(session.opened[0].instructions).not.toContain('Example Assistant');
    expect(session.spoken[0]).toBe(RECORDING_CONSENT_QUESTION);
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: expect.objectContaining({ phase: 'asking' }),
          recordedAtMs: 1000,
        }),
        expect.objectContaining({
          state: expect.objectContaining({ phase: 'granted' }),
          recordedAtMs: 1000,
        }),
      ]),
    );
  });

  it('re-asks once after an unclear answer and refuses recording after a second unclear answer', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'unclear', utterance: 'ええと', atMs: 1000 },
      { reply: 'unclear', utterance: 'わからない', atMs: 2000 },
    ];
    const useCase = run(session);
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      'すみません、もう一度お伺いしてもよろしいでしょうか？',
      RECORDING_CONSENT_QUESTION,
    ]);
    expect(session.closeCount).toBe(1);
  });

  it('does not open when the cost limit already requires closing and closes idempotently', async () => {
    const session = new FakeSession();
    session.billed = 120;
    const useCase = run(session, [], { costLimitUsd: 0.1 });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    await useCase.close();
    expect(session.opened).toEqual([]);
    expect(session.closeCount).toBe(1);
  });

  it('closes without recording when stopped while waiting for consent', async () => {
    const session = new FakeSession();
    const useCase = run(session, [], { isStopped: () => true });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.closeCount).toBe(1);
  });
});

describe('VoiceConsentSessionRunUseCase two-question consent', () => {
  it('classifies the complete utterance rather than the adapter reply label', async () => {
    const session = new FakeSession();
    session.replies = [
      {
        reply: 'ok',
        utterance: 'いいえ、録画も文字起こしも結構です',
        atMs: 1100,
      },
      { reply: 'ok', utterance: 'いいえ', atMs: 1200 },
    ];
    const useCase = run(session, [], {
      captions: [
        { speaker: 'Guest Taro', text: 'いいえ、録画も文字起こしも結構です' },
        { speaker: 'Guest Taro', text: 'いいえ' },
      ],
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
    ]);
  });

  it('does not close the meeting until the refusal farewell has finished speaking', async () => {
    const order: string[] = [];
    const session = new FakeSession();
    session.replies = [
      {
        reply: 'refused',
        utterance: 'いいえ、録画も文字起こしも結構です',
        atMs: 1100,
      },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ];
    session.speak = async (text) => {
      order.push(`start:${text}`);
      if (text.includes('承知いたしました')) order.push('finished');
    };
    session.close = async () => {
      order.push('close');
    };
    const useCase = run(session, [], {
      captions: [
        { speaker: 'Guest Taro', text: 'いいえ、録画も文字起こしも結構です' },
      ],
    });

    await useCase.requestRecordingConsent();
    expect(order.indexOf('finished')).toBeLessThan(order.indexOf('close'));
  });

  it('prepares recording before asking for consent and starts capture only after consent', async () => {
    const order: string[] = [];
    const session = new FakeSession();
    const useCase = run(session, [], {
      recorder: {
        prepare: async () => {
          order.push('prepare');
        },
        start: async () => {
          order.push('start');
        },
      },
    });
    session.speak = async (text) => {
      order.push(`speak:${text}`);
    };

    await useCase.requestRecordingConsent();
    expect(order.indexOf('prepare')).toBeLessThan(
      order.indexOf(`speak:${RECORDING_CONSENT_QUESTION}`),
    );
    expect(order.indexOf('start')).toBeLessThan(
      order.indexOf('speak:ありがとうございます。では開始させていただきます。'),
    );
  });

  it('does not claim to record when recorder.start fails', async () => {
    const session = new FakeSession();
    const log: string[] = [];
    const useCase = run(session, [], {
      recorder: {
        start: async () => {
          throw new Error('recorder unavailable');
        },
      },
      captions: [{ speaker: 'Guest Taro', text: 'はい' }],
      log: (message) => log.push(message),
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.spoken).not.toContain(
      'ありがとうございます。では開始させていただきます。',
    );
    expect(session.spoken).toContain(
      'ありがとうございます。では文字起こしだけ開始させていただきます。',
    );
    expect(log.join('\n')).not.toContain('録画を開始しました');
  });

  it('starts recording before speaking the granted recording reply', async () => {
    const order: string[] = [];
    const session = new FakeSession();
    session.speak = async (text) => {
      order.push(`speak:${text}`);
    };
    const useCase = run(session, [], {
      recorder: {
        start: async () => {
          order.push('recorder-start');
        },
      },
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    expect(order.indexOf('recorder-start')).toBeLessThan(
      order.indexOf('speak:ありがとうございます。では開始させていただきます。'),
    );
  });

  it('speaks the first recording sentence within one second of capture start', async () => {
    let nowMs = 1000;
    let recordingStartedAtMs = -1;
    let firstVoiceAtMs = -1;
    const session = new FakeSession();
    session.speak = async (text) => {
      session.spoken.push(text);
      if (text === 'ありがとうございます。では開始させていただきます。')
        firstVoiceAtMs = nowMs;
    };
    const useCase = run(session, [], {
      now: () => nowMs,
      recorder: {
        start: async () => {
          recordingStartedAtMs = nowMs;
          nowMs += 900;
        },
      },
    });

    await useCase.requestRecordingConsent();
    expect(firstVoiceAtMs - recordingStartedAtMs).toBeLessThanOrEqual(1000);
  });

  it('keeps the first recording voice within one second even when starting capture takes time', async () => {
    let nowMs = 1000;
    let recordingStartedAtMs = -1;
    let firstVoiceAtMs = -1;
    const session = new FakeSession();
    session.speak = async (text) => {
      session.spoken.push(text);
      if (text === 'ありがとうございます。では開始させていただきます。')
        firstVoiceAtMs = nowMs;
    };
    const useCase = run(session, [], {
      now: () => nowMs,
      recorder: {
        start: async () => {
          nowMs += 2001;
          recordingStartedAtMs = nowMs;
        },
      },
    });

    await useCase.requestRecordingConsent();

    expect(firstVoiceAtMs - recordingStartedAtMs).toBeLessThanOrEqual(1000);
  });

  it('asks the transcription question after a refusal and returns transcription-only on an ok', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: '録画は嫌です', atMs: 1100 },
      { reply: 'ok', utterance: '文字起こしはお願いします', atMs: 1200 },
    ];
    const records: { question: string; state: { phase: string } }[] = [];
    const useCase = run(session, records as unknown[], {
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      captions: [{ speaker: 'Guest Taro', text: '文字起こしはお願いします' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
      'ありがとうございます。では文字起こしだけ開始させていただきます。',
    ]);
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question: 'recording-and-transcription',
          state: expect.objectContaining({ phase: 'refused' }),
        }),
        expect.objectContaining({
          question: 'transcription',
          state: expect.objectContaining({ phase: 'granted' }),
        }),
      ]),
    );
    expect(session.closeCount).toBe(0);
  });

  it.each([
    'いいえ、録画も文字起こしも結構です。',
    '録画も文字起こしも結構です',
  ])(
    'does not ask the transcription question when both consents are refused at once: %s',
    async (utterance) => {
      const session = new FakeSession();
      const records: unknown[] = [];
      session.replies = [{ reply: 'refused', utterance, atMs: 1100 }];
      const useCase = run(session, records, {
        sleep: inertCostWatchSleep,
        isStopped: () => false,
      });

      await expect(useCase.requestRecordingConsent()).resolves.toBe(
        'not-granted',
      );
      expect(session.spoken).toEqual([
        RECORDING_CONSENT_QUESTION,
        '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
      ]);
      expect(records).not.toContainEqual(
        expect.objectContaining({ question: 'transcription' }),
      );
    },
  );

  it('returns not-granted when both recording and transcription are refused', async () => {
    const session = new FakeSession();
    const recorder = { start: jest.fn(async () => undefined) };
    session.replies = [
      { reply: 'refused', utterance: 'いいえ', atMs: 1100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ];
    const useCase = run(session, [], { recorder });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
      '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
    ]);
    expect(recorder.start).not.toHaveBeenCalled();
  });

  it('speaks the retry apology and asks the same question again after an unclear answer', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'unclear', utterance: 'ええと', atMs: 1100 },
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
    ];
    await run(session, [], {
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    }).requestRecordingConsent();
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      'すみません、もう一度お伺いしてもよろしいでしょうか？',
      RECORDING_CONSENT_QUESTION,
      'ありがとうございます。では開始させていただきます。',
    ]);
  });

  it('lets only the repeat apology and question yield to a participant who is answering', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'unclear', utterance: 'ええと', atMs: 1100 },
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
    ];

    await run(session, [], {
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    }).requestRecordingConsent();

    expect(session.yieldingSpoken).toEqual([
      'すみません、もう一度お伺いしてもよろしいでしょうか？',
      RECORDING_CONSENT_QUESTION,
    ]);
  });

  it('gives the facilitator name and robot identity from the configuration', async () => {
    const session = new FakeSession();
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: inertCostWatchSleep,
      isStopped: () => false,
      log: () => undefined,
      facilitator: {
        facilitatorName: 'Facilitator',
        companyName: 'テスト株式会社',
        meetingStartAtMs: 0,
        meetingEndAtMs: 3600000,
        greetingText: '',
        closingText: '',
        agenda: [],
        timeAnnouncementMinutesBeforeEnd: [10, 5],
        botSpeakerName: 'Facilitator',
        internalSpeakerNames: [],
        externalSpeakerNames: ['Guest Taro'],
        externalGuestCount: 1,
        internalGuestNames: [],
      },
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    expect(session.opened[0].instructions).toEqual(
      expect.stringContaining('テスト株式会社'),
    );
    expect(session.opened[0].instructions).toEqual(
      expect.stringContaining('ロボット'),
    );
    expect(session.opened[0].instructions).not.toContain('Example Assistant');
  });
});

describe('VoiceConsentSessionRunUseCase answer attribution', () => {
  const questionsSpoken = (session: FakeSession) =>
    session.spoken.filter(
      (text) =>
        text === RECORDING_CONSENT_QUESTION ||
        text === TRANSCRIPTION_CONSENT_QUESTION,
    );
  const grantedPhases = (records: unknown[]) =>
    records.filter(
      (record) =>
        (record as { state: { phase: string } }).state.phase === 'granted',
    );

  it('grants on an ok from an external caption speaker and records who answered', async () => {
    const session = new FakeSession();
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: expect.objectContaining({ phase: 'granted' }),
          participant: 'external',
          speakerName: 'Guest Taro',
        }),
      ]),
    );
  });

  it('does not grant on an ok from a tenant user, and asks once more', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: 'Example Host', text: 'はい' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(questionsSpoken(session)).toEqual([
      RECORDING_CONSENT_QUESTION,
      RECORDING_CONSENT_QUESTION,
    ]);
    expect(grantedPhases(records)).toEqual([]);
  });

  it('does not grant on the bot own voice echoing an ok', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: 'Facilitator', text: 'はい' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('does not grant on an ok that has no caption', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('does not grant on an ok whose caption has no speaker', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: null, text: 'はい' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('does not grant on an ok from a speaker named in neither list', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: '社内 太郎', text: 'はい' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('never grants when the external speaker list is empty', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: { ...internalFacilitator, externalSpeakerNames: [] },
      captions: [guestAnswerCaption],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('still refuses recording when a tenant user refuses', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: 'だめ', atMs: 1100 },
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
    ];
    const useCase = run(session, [], {
      facilitator: internalFacilitator,
      captions: [
        { speaker: 'Example Host', text: 'だめ' },
        { speaker: 'Guest Taro', text: 'はい' },
      ],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(questionsSpoken(session)).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
    ]);
  });

  it('still refuses recording when a refusal has no caption', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: 'だめ', atMs: 1100 },
      { reply: 'refused', utterance: 'だめ', atMs: 1200 },
    ];
    const useCase = run(session, [], { captions: [] });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
  });

  it('does not treat an answer as external only because no other participant is on the internal list', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: { ...internalFacilitator, externalSpeakerNames: [] },
      captions: [],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
    expect(records).not.toContainEqual(
      expect.objectContaining({ participant: 'external' }),
    );
  });

  it('uses the only other participant name when the answer has no caption', async () => {
    const session = new FakeSession();
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          participant: 'external',
          speakerName: 'Guest Taro',
        }),
      ]),
    );
  });

  it('uses the active-speaker decision when multiple participants have no matching caption text', async () => {
    const session = new FakeSession();
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: null, text: '別の表現' }],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Example Host', 'Guest Taro'],
        listActiveSpeakerNames: async () => ['Guest Taro'],
      },
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          participant: 'external',
          speakerName: 'Guest Taro',
        }),
      ]),
    );
  });

  it('asks again only when internal and external participants are both present and neither source decides', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const useCase = run(session, [], {
      facilitator: internalFacilitator,
      captions: [],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Example Host', 'Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(questionsSpoken(session)).toEqual([
      RECORDING_CONSENT_QUESTION,
      RECORDING_CONSENT_QUESTION,
    ]);
  });
});

describe('VoiceConsentSessionRunUseCase timing and conversation log', () => {
  it('speaks the stop-recording acknowledgement exactly once', async () => {
    const session = new FakeSession();
    const useCase = run(session, []);
    await useCase.requestRecordingConsent();

    session.listener?.({ utterance: '録画を止めてください', reply: 'unclear' });
    session.listener?.({ utterance: '録画を止めてください', reply: 'unclear' });

    expect(
      session.spoken.filter(
        (text) =>
          text ===
          '承知いたしました。録画と文字起こしを止めて、これまでの記録も削除いたします。',
      ),
    ).toHaveLength(1);
  });

  it('does not log the utterance text when a participant requests stopping', async () => {
    const logs: string[] = [];
    const session = new FakeSession();
    const useCase = run(session, [], {
      log: (message) => logs.push(message),
    });
    await useCase.requestRecordingConsent();

    session.listener?.({
      utterance: '録画を止めてください。秘密の発言です',
      reply: 'unclear',
    });

    expect(logs.join('\n')).not.toContain('秘密の発言です');
  });

  it('decides within the attribution deadline without a fixed wait when the reply caption is present', async () => {
    let nowMs = 1000;
    const sleepCalls: number[] = [];
    let sleepCallCount = 0;
    const session = new FakeSession();
    session.waitForConsentReply = async () => {
      nowMs = 1200;
      return { reply: 'ok', utterance: 'はい', atMs: nowMs };
    };
    const records: { recordedAtMs: number; state: { phase: string } }[] = [];
    const useCase = run(session, records as unknown[], {
      now: () => nowMs,
      sleep: async (milliseconds) => {
        if (++sleepCallCount > 1000)
          throw new Error('timing test exceeded 1000 fake sleep calls');
        sleepCalls.push(milliseconds);
      },
      captions: [{ speaker: 'Guest Taro', text: 'はい' }],
      costLimitUsd: 0.1,
    });
    session.speak = async (text) => {
      session.spoken.push(text);
      if (text === 'ありがとうございます。では開始させていただきます。')
        session.billed = 120;
    };

    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');

    const decision = records.find((record) => record.state.phase === 'granted');
    expect(decision).toBeDefined();
    if (decision === undefined)
      throw new Error('granted decision was not recorded');
    expect(decision.recordedAtMs - 1200).toBeLessThanOrEqual(1500);
    expect(sleepCalls).not.toContain(3000);
    expect(session.closeCount).toBe(1);
  });

  it('decides within the attribution deadline when the reply caption arrives while waiting', async () => {
    let nowMs = 1000;
    const sleepCalls: number[] = [];
    let sleepCallCount = 0;
    const session = new FakeSession();
    session.waitForConsentReply = async () => {
      nowMs = 1200;
      return { reply: 'ok', utterance: 'はい', atMs: nowMs };
    };
    const records: { recordedAtMs: number; state: { phase: string } }[] = [];
    const useCase: VoiceConsentSessionRunUseCase = run(
      session,
      records as unknown[],
      {
        now: () => nowMs,
        captions: [],
        participantDirectory: {
          listOtherParticipantNames: async () => ['Guest Taro'],
          listActiveSpeakerNames: async () => [],
        },
        costLimitUsd: 0.1,
        sleep: async (milliseconds) => {
          if (++sleepCallCount > 1000)
            throw new Error('timing test exceeded 1000 fake sleep calls');
          sleepCalls.push(milliseconds);
          nowMs += milliseconds;
          useCase.noteCaption({
            timestamp: 't',
            speaker: 'Guest Taro',
            text: 'はい',
          });
        },
      },
    );
    session.speak = async (text) => {
      session.spoken.push(text);
      if (text === 'ありがとうございます。では開始させていただきます。')
        session.billed = 120;
    };

    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');

    const decision = records.find((record) => record.state.phase === 'granted');
    expect(decision).toBeDefined();
    if (decision === undefined)
      throw new Error('granted decision was not recorded');
    expect(decision.recordedAtMs - 1200).toBeLessThanOrEqual(1500);
    expect(sleepCalls).not.toContain(3000);
    expect(session.closeCount).toBe(1);
  });
});

describe('VoiceConsentSessionRunUseCase after consent', () => {
  it.each([
    {
      name: 'recording consent',
      replies: [{ reply: 'ok' as const, utterance: 'はい', atMs: 1200 }],
      captions: [{ speaker: 'Guest Taro', text: 'はい' }],
      expected: 'granted' as const,
    },
    {
      name: 'transcription-only consent',
      replies: [
        { reply: 'refused' as const, utterance: '録画は嫌です', atMs: 1100 },
        {
          reply: 'ok' as const,
          utterance: '文字起こしはお願いします',
          atMs: 1200,
        },
      ],
      captions: [
        { speaker: 'Guest Taro', text: '録画は嫌です' },
        { speaker: 'Guest Taro', text: '文字起こしはお願いします' },
      ],
      expected: 'transcription-only' as const,
    },
  ])(
    'starts the cost watch after $name and closes when its limit is reached',
    async ({ replies, captions, expected }) => {
      const session = new FakeSession();
      session.replies = replies;
      const sleepCalls: number[] = [];
      const useCase = run(session, [], {
        costLimitUsd: 0.1,
        captions,
        sleep: async (milliseconds) => {
          sleepCalls.push(milliseconds);
          session.billed = 120;
        },
      });
      const watchCost = jest
        .spyOn(
          useCase as unknown as { watchCost: () => Promise<void> },
          'watchCost',
        )
        .mockResolvedValue(undefined);

      await expect(useCase.requestRecordingConsent()).resolves.toBe(expected);
      expect(watchCost).toHaveBeenCalledTimes(1);
      watchCost.mockRestore();
      await (
        useCase as unknown as { watchCost: () => Promise<void> }
      ).watchCost();

      expect(sleepCalls).toContain(1000);
      expect(session.closeCount).toBe(1);
    },
  );

  it('stops the recording only on the stop command, never on a refusal word in ordinary speech', async () => {
    const cases: {
      utterance: string;
      reply: 'refused' | 'unclear';
      stops: number;
    }[] = [
      { utterance: 'それはできません', reply: 'refused', stops: 0 },
      { utterance: 'いいえ、録画は嫌です', reply: 'refused', stops: 0 },
      { utterance: '録画を止めないでください', reply: 'refused', stops: 0 },
      { utterance: '録画を止めてください', reply: 'unclear', stops: 1 },
    ];
    for (const testCase of cases) {
      const session = new FakeSession();
      const stops: number[] = [];
      const useCase = run(session, [], {
        onStopRequested: () => stops.push(1),
        participantDirectory: {
          listOtherParticipantNames: async () => ['Guest Taro'],
          listActiveSpeakerNames: async () => [],
        },
      });
      await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
      session.listener?.({
        utterance: testCase.utterance,
        reply: testCase.reply,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect({ utterance: testCase.utterance, stops: stops.length }).toEqual({
        utterance: testCase.utterance,
        stops: testCase.stops,
      });
    }
  });
});

describe('VoiceConsentSessionRunUseCase facilitation', () => {
  const facilitator = {
    facilitatorName: 'Facilitator',
    companyName: 'テスト株式会社',
    meetingStartAtMs: 0,
    meetingEndAtMs: 20 * 60000,
    greetingText: 'こんにちは、テスト株式会社の Facilitator です。',
    closingText: 'そろそろまとめに入ります。',
    agenda: [{ title: '一つ目', handOffText: '次は二つ目の議題です。' }],
    timeAnnouncementMinutesBeforeEnd: [10, 5],
    botSpeakerName: 'Facilitator',
    internalSpeakerNames: ['Example Host'],
    externalSpeakerNames: ['Guest Taro'],
    externalGuestCount: 1,
    internalGuestNames: [],
  };

  it('speaks the greeting before the consent question', async () => {
    const session = new FakeSession();
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: inertCostWatchSleep,
      isStopped: () => false,
      log: () => undefined,
      facilitator,
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    expect(session.spoken[0]).toBe(facilitator.greetingText);
    expect(session.spoken[1]).toBe(RECORDING_CONSENT_QUESTION);
  });

  it('does not start the closing while a customer utterance is incomplete', async () => {
    const session = new FakeSession();
    let nowMs = 0;
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => nowMs,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator: { ...facilitator, meetingEndAtMs: 1000 },
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.speechListener?.({
      speechId: 'customer-question',
      speakerRole: 'participant',
      text: '質問があります',
      startedAtMs: 0,
      completed: false,
    });
    nowMs = 1000;

    await useCase.tickFacilitation();

    expect(session.spoken).not.toContain(facilitator.closingText);
  });

  const startTimedMeeting = async (meetingEndAtMs: number) => {
    const session = new FakeSession();
    const clock = { nowMs: 0 };
    const spokenAt: { text: string; atMs: number }[] = [];
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => clock.nowMs,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator: { ...facilitator, meetingEndAtMs },
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.onSpeak = (text) => spokenAt.push({ text, atMs: clock.nowMs });
    const emit = (
      speakerRole: VoiceSpeech['speakerRole'],
      text: string,
      completed: boolean,
    ) =>
      session.speechListener?.({
        speechId: speakerRole,
        speakerRole,
        text,
        startedAtMs: clock.nowMs,
        completed,
      });
    const timeline = async (
      untilMs: number,
      events: [number, () => void][] = [],
    ) => {
      while (clock.nowMs < untilMs) {
        clock.nowMs += 100;
        for (const [atMs, event] of events) if (atMs === clock.nowMs) event();
        await useCase.tickFacilitation();
      }
    };
    return {
      spokenAt,
      closings: () =>
        spokenAt.filter(({ text }) => text === facilitator.closingText),
      timeline,
      participantVoiceStarts: () => emit('participant', '', false),
      participantWords: () => emit('participant', '質問です', false),
      participantVoiceEnds: () => emit('participant', '', true),
      botText: () => emit('bot', '答えです', false),
      botVoiceStarts: () => emit('bot', '', false),
      botVoiceEnds: () => emit('bot', '', true),
    };
  };

  it('starts the closing only after the voice of the answer to the last utterance has ended', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(30000, [
      [9000, meeting.participantVoiceStarts],
      [10000, meeting.participantWords],
      [13100, meeting.participantVoiceEnds],
      [13300, meeting.botText],
      [16300, meeting.botVoiceStarts],
      [20500, meeting.botVoiceEnds],
    ]);

    expect(meeting.closings()).toEqual([
      { text: facilitator.closingText, atMs: 20500 },
    ]);
  });

  it('starts the closing six seconds after the participant voice ends when no answer comes', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(30000, [
      [9000, meeting.participantVoiceStarts],
      [10000, meeting.participantWords],
      [13100, meeting.participantVoiceEnds],
    ]);

    expect(meeting.closings()).toEqual([
      { text: facilitator.closingText, atMs: 19100 },
    ]);
  });

  it('closes after the exchange of a participant who goes on talking past the scheduled end', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(40000, [
      [9000, meeting.participantVoiceStarts],
      [10000, meeting.participantWords],
      [13000, meeting.participantVoiceEnds],
      [15000, meeting.participantVoiceStarts],
      [16000, meeting.participantWords],
      [20000, meeting.participantWords],
      [21000, meeting.participantVoiceEnds],
      [25000, meeting.botVoiceStarts],
      [28000, meeting.botVoiceEnds],
    ]);

    expect(meeting.closings()).toEqual([
      { text: facilitator.closingText, atMs: 28000 },
    ]);
  });

  it('holds the remaining-time notice until the owed answer has been voiced', async () => {
    const meeting = await startTimedMeeting(11 * 60000);

    await meeting.timeline(70000, [
      [57000, meeting.participantVoiceStarts],
      [58000, meeting.participantWords],
      [59000, meeting.participantVoiceEnds],
      [62000, meeting.botVoiceStarts],
      [66000, meeting.botVoiceEnds],
    ]);

    expect(meeting.spokenAt).toEqual([
      { text: expect.stringContaining('残り約10分'), atMs: 66000 },
    ]);
  });

  it('does not postpone the closing for ever under continuous background noise', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(30000, [[9000, meeting.participantVoiceStarts]]);

    expect(meeting.closings()).toEqual([
      { text: facilitator.closingText, atMs: 17600 },
    ]);
  });

  it('does not postpone the closing for ever under repeated noise bursts', async () => {
    const meeting = await startTimedMeeting(11600);
    const bursts = Array.from(
      { length: 30 },
      (_, index) => 9000 + index * 1000,
    );

    await meeting.timeline(30000, [
      ...bursts.map((atMs): [number, () => void] => [
        atMs,
        meeting.participantVoiceStarts,
      ]),
      ...bursts.map((atMs): [number, () => void] => [
        atMs + 500,
        meeting.participantVoiceEnds,
      ]),
    ]);

    expect(meeting.closings()).toEqual([
      { text: facilitator.closingText, atMs: 17600 },
    ]);
  });

  it('announces the remaining time and the closing from the tick, once each, and stops after close', async () => {
    const session = new FakeSession();
    let nowMs = 0;
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => nowMs,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator,
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.speechListener?.({
      speechId: 'participant-speech',
      speakerRole: 'participant',
      text: '発話中',
      startedAtMs: nowMs,
      completed: false,
    });
    nowMs = 10 * 60000 + 1;
    await useCase.tickFacilitation();
    session.speechListener?.({
      speechId: 'participant-speech',
      speakerRole: 'participant',
      text: '発話中',
      startedAtMs: nowMs,
      completed: true,
    });
    nowMs = 15 * 60000 + 1;
    await useCase.tickFacilitation();
    nowMs = 20 * 60000;
    await useCase.tickFacilitation();
    await useCase.tickFacilitation();
    expect(session.spoken.slice(3)).toEqual([
      expect.stringContaining('残り約10分'),
      expect.stringContaining('残り約5分'),
      facilitator.closingText,
    ]);
    await useCase.close();
    nowMs = 20 * 60000 + 1;
    await useCase.tickFacilitation();
    expect(session.spoken).toHaveLength(6);
  });

  it('hands off the agenda item when a participant asks for the next agenda item', async () => {
    const session = new FakeSession();
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => 0,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator: {
        ...facilitator,
        agenda: [
          { title: '一つ目', handOffText: '一つ目の議題です。' },
          { title: '二つ目', handOffText: '次は二つ目の議題です。' },
        ],
      },
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.listener?.({
      utterance: '次の議題に進みましょう',
      reply: 'unclear',
    });
    expect(session.spoken).toContain('次は二つ目の議題です。');
  });

  it('keeps transcription-only running and stops it when a participant asks to stop transcription', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: '録画は嫌です', atMs: 1100 },
      { reply: 'ok', utterance: '文字起こしはお願いします', atMs: 1200 },
    ];
    const stops: number[] = [];
    const useCase = run(session, [], {
      onStopRequested: () => stops.push(1),
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      captions: [{ speaker: 'Guest Taro', text: '文字起こしはお願いします' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.closeCount).toBe(0);
    session.listener?.({
      utterance: '文字起こしを止めてください',
      reply: 'unclear',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stops).toEqual([1]);
  });
});

describe('isStopRecordingRequest', () => {
  it.each([
    ['録画を止めてください', true],
    ['録画を停止してください', true],
    ['録画をやめて', true],
    ['文字起こしを止めてください', true],
    ['文字起こしをやめて', true],
    ['録画を止めないでください', false],
    ['文字起こしは停止しないでください', false],
    ['録画は途中で止まっていませんか', false],
    ['録画をやめてはいけません', false],
    ['録画を止めてもいいですか', false],
    ['はい、録画してもいいですよ', false],
    ['いいえ、録画は結構です', false],
  ])('classifies %s as %s', (utterance, expected) => {
    expect(isStopRecordingRequest(utterance)).toBe(expected);
  });
});

describe('VoiceConsentSessionRunUseCase recording start screen', () => {
  it('clears the caption before the recording starts', async () => {
    const order: string[] = [];
    const useCase = run(new FakeSession(), [], {
      sleep: inertCostWatchSleep,
      isStopped: () => false,
      recorder: {
        start: async () => {
          order.push('record');
        },
      },
      conversationRecorder: {
        noteCaption: () => undefined,
        noteSpeech: () => undefined,
        noteRecordingStarted: () => undefined,
        clearCaption: async () => {
          order.push('clear');
        },
        grantConsent: async () => undefined,
        discard: async () => undefined,
        flush: async () => undefined,
      },
    });

    await useCase.requestRecordingConsent();

    expect(order).toEqual(['clear', 'record']);
  });

  it('records the first video capture moment after recorder start resolves', async () => {
    let recordingOriginAtMs: number | null = null;
    const recordingStartedAtMs: number[] = [];
    const useCase = run(new FakeSession(), [], {
      sleep: inertCostWatchSleep,
      isStopped: () => false,
      recorder: {
        start: async () => {
          await Promise.resolve();
          recordingOriginAtMs = 4321;
        },
        recordingOriginAtMs: () => recordingOriginAtMs,
      },
      conversationRecorder: {
        noteCaption: () => undefined,
        noteSpeech: () => undefined,
        noteRecordingStarted: (atMs) => recordingStartedAtMs.push(atMs),
        grantConsent: async () => undefined,
        discard: async () => undefined,
        flush: async () => undefined,
      },
    });

    await useCase.requestRecordingConsent();

    expect(recordingStartedAtMs).toEqual([4321]);
  });
});

describe('VoiceConsentSessionRunUseCase departure while waiting for consent', () => {
  const startAtMs = 1000;

  const runInVirtualTime = async (scenario: {
    countAt: (elapsedMs: number) => number | null;
    consentReplyAtMs: number | null;
  }) => {
    let nowMs = startAtMs;
    let finished = false;
    const timers: { atMs: number; fire: () => void }[] = [];
    const delay = (milliseconds: number): Promise<void> =>
      new Promise((resolve) => {
        timers.push({ atMs: nowMs + milliseconds, fire: resolve });
      });
    const session = new FakeSession();
    session.waitForConsentReply = async (
      timeoutMs = 0,
    ): Promise<VoiceConsentReplyEvent | null> => {
      const replyAtMs =
        scenario.consentReplyAtMs === null
          ? null
          : startAtMs + scenario.consentReplyAtMs;
      if (replyAtMs !== null && replyAtMs <= nowMs + timeoutMs) {
        await delay(Math.max(0, replyAtMs - nowMs));
        return { reply: 'ok', utterance: 'はい', atMs: nowMs };
      }
      await delay(timeoutMs);
      return null;
    };
    const participantDirectory = {
      listOtherParticipantNames: async (): Promise<string[]> =>
        scenario.countAt(nowMs - startAtMs) === 0 ? [] : ['Guest Taro'],
      listActiveSpeakerNames: async (): Promise<string[]> => [],
      countOtherParticipants: async (): Promise<number | null> =>
        scenario.countAt(nowMs - startAtMs),
    };
    const useCase = run(session, [], {
      now: () => nowMs,
      sleep: delay,
      isStopped: () => finished,
      participantDirectory,
    });
    let outcome: { scope: string; elapsedMs: number } | null = null;
    void useCase.requestRecordingConsent().then((scope) => {
      outcome = { scope, elapsedMs: nowMs - startAtMs };
    });
    for (let step = 0; step < 2000 && outcome === null; step += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      if (outcome !== null) break;
      timers.sort((left, right) => left.atMs - right.atMs);
      const next = timers.shift();
      if (!next) continue;
      nowMs = Math.max(nowMs, next.atMs);
      next.fire();
    }
    finished = true;
    const settled = outcome as { scope: string; elapsedMs: number } | null;
    if (settled === null) throw new Error('consent request never finished');
    return { ...settled, session };
  };

  it.each([
    { question: 'first', leftAtMs: 5000, questionsAsked: 1 },
    { question: 'second', leftAtMs: 40000, questionsAsked: 2 },
  ])(
    'stops within 3 s when everyone leaves during the $question question',
    async ({ leftAtMs, questionsAsked }) => {
      const result = await runInVirtualTime({
        countAt: (elapsedMs) => (elapsedMs < leftAtMs ? 1 : 0),
        consentReplyAtMs: null,
      });

      expect(result.scope).toBe('not-granted');
      expect(result.elapsedMs).toBeGreaterThanOrEqual(leftAtMs);
      expect(result.elapsedMs).toBeLessThanOrEqual(leftAtMs + 3000);
      expect(result.session.closeCount).toBe(1);
      expect(
        result.session.spoken.filter((text) => text.includes('録画')),
      ).toHaveLength(questionsAsked);
    },
  );

  it.each([
    { situation: 'others remain', countAt: () => 2 },
    { situation: 'every reading fails', countAt: () => null },
    {
      situation: 'one reading fails while others remain',
      countAt: (elapsedMs: number) =>
        elapsedMs >= 5000 && elapsedMs < 5500 ? null : 1,
    },
    {
      situation: 'readings keep failing after others were seen',
      countAt: (elapsedMs: number) => (elapsedMs < 5000 ? 1 : null),
    },
  ])('keeps waiting for consent when $situation', async ({ countAt }) => {
    const result = await runInVirtualTime({
      countAt,
      consentReplyAtMs: 12000,
    });

    expect(result.scope).toBe('granted');
    expect(result.elapsedMs).toBeGreaterThanOrEqual(12000);
  });
});

describe('recording acknowledgement timing contract', () => {
  it('corrects the acknowledgement when recorder.start fails later', async () => {
    const session = new FakeSession();
    const useCase = run(session, [], {
      recorder: {
        start: () =>
          new Promise<void>((_resolve, reject) => {
            setTimeout(() => reject(new Error('start failed')), 20);
          }),
      },
    });
    await useCase.requestRecordingConsent();
    expect(session.spoken).toContain(
      '申し訳ありません。録画は開始できませんでした。文字起こしだけ開始させていただきます。',
    );
  });

  it('speaks the acknowledgement before recorder.start resolves', async () => {
    let releaseStart!: () => void;
    const start = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const session = new FakeSession();
    const useCase = run(session, [], {
      recorder: { start: () => start },
    });
    const consent = useCase.requestRecordingConsent();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(session.spoken).toContain(
      'ありがとうございます。では開始させていただきます。',
    );
    releaseStart();
    await consent;
  });

  it('does not acknowledge when recorder.start rejects immediately', async () => {
    const session = new FakeSession();
    const useCase = run(session, [], {
      recorder: {
        start: async () => Promise.reject(new Error('start failed')),
      },
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBeDefined();
    expect(session.spoken).not.toContain(
      'ありがとうございます。では開始させていただきます。',
    );
  });
});

describe('VoiceConsentSessionRunUseCase external participant judgement', () => {
  type GuestFields = {
    externalGuestCount?: number;
    internalGuestNames?: string[][];
  };

  type Meeting = {
    internal?: string[];
    external?: string[];
    bot?: string;
    guests?: GuestFields;
    participants?: string[];
    active?: string[];
    caption?: string;
    captionText?: string;
  };

  const invitedGuests = (
    externalGuestCount: number,
    internalGuestNames: string[][] = [['Hanako Aoyama']],
  ): GuestFields => ({
    externalGuestCount,
    internalGuestNames,
  });

  const answerYes = async (meeting: Meeting) => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: {
      state: { phase: string };
      participant: string | null;
    }[] = [];
    const recorder = { start: jest.fn(async () => undefined) };
    const { participants } = meeting;
    const useCase = run(session, records as unknown[], {
      facilitator: {
        ...internalFacilitator,
        greetingText: '',
        botSpeakerName: meeting.bot ?? 'Facilitator',
        internalSpeakerNames: meeting.internal ?? ['Hanako Aoyama'],
        externalSpeakerNames: meeting.external ?? [],
        externalGuestCount: undefined,
        internalGuestNames: undefined,
        ...(meeting.guests ?? {
          externalGuestCount: 1,
          internalGuestNames: [],
        }),
      },
      captions:
        meeting.caption === undefined
          ? []
          : [
              {
                speaker: meeting.caption,
                text: meeting.captionText ?? 'はい',
              },
            ],
      participantDirectory:
        participants === undefined
          ? null
          : {
              listOtherParticipantNames: async () => participants,
              listActiveSpeakerNames: async () => meeting.active ?? [],
            },
      recorder,
    });
    const scope = await useCase.requestRecordingConsent();
    return {
      scope,
      recordingStarts: recorder.start.mock.calls.length,
      judgements: records
        .map((record) => record.participant)
        .filter((participant) => participant !== null),
    };
  };

  const recordedAsExternal = {
    scope: 'granted',
    recordingStarts: 1,
    judgements: ['external'],
  };

  const expectNoRecording = (result: Awaited<ReturnType<typeof answerYes>>) => {
    expect(result.scope).toBe('not-granted');
    expect(result.recordingStarts).toBe(0);
    expect(result.judgements).not.toContain('external');
  };

  const sameNames: [string, string][] = [
    ['青山 花子', '花子 青山'],
    ['青山 花子', '青山花子'],
    ['青山花子', '花子 青山'],
    ['花子 青山', '青山花子'],
    ['青山 花子', '青山\u3000花子'],
    ['Hanako Aoyama', 'aoyama hanako'],
    ['Hanako Aoyama', 'HANAKO AOYAMA'],
    ['Hanako Aoyama', 'AoyamaHanako'],
    ['Hanako Aoyama', 'Ｈａｎａｋｏ　Ａｏｙａｍａ'],
    ['アオヤマ ハナコ', 'ﾊﾅｺ ｱｵﾔﾏ'],
    ['Aoyama Hanako', 'HanakoAoyama'],
    ['HanakoAoyama', 'Aoyama Hanako'],
    ['Hanako Midori Aoyama', 'AoyamaHanakoMidori'],
  ];

  it.each(sameNames)(
    'records when the answerer %#: configured external %s is shown in the meeting as %s',
    async (configured, shown) => {
      await expect(
        answerYes({
          internal: ['Ichiro Midori'],
          external: [configured],
          caption: shown,
        }),
      ).resolves.toEqual(recordedAsExternal);
      await expect(
        answerYes({
          internal: ['Ichiro Midori'],
          external: [configured],
          participants: ['Ichiro Midori', shown],
          active: [shown],
        }),
      ).resolves.toEqual(recordedAsExternal);
    },
  );

  it.each(sameNames)(
    'does not record when the answerer %#: configured internal %s is shown in the meeting as %s',
    async (configured, shown) => {
      for (const meeting of [
        { internal: [configured], caption: shown },
        {
          internal: [configured],
          guests: invitedGuests(1, [[configured]]),
          participants: [shown],
          caption: shown,
        },
        {
          internal: ['Ichiro Midori', configured],
          guests: invitedGuests(1, [['Ichiro Midori']]),
          participants: ['Ichiro Midori', shown],
          active: [shown],
        },
      ]) {
        const result = await answerYes(meeting);
        expectNoRecording(result);
        expect(result.judgements).toContain('internal');
      }
    },
  );

  it.each<[string, Meeting]>([
    [
      'the meeting has only one internal person',
      { participants: ['Hanako Aoyama'], caption: 'Hanako Aoyama' },
    ],
    [
      'the meeting has only internal people',
      {
        internal: ['Hanako Aoyama', 'Ichiro Midori'],
        guests: invitedGuests(2, [['Hanako Aoyama'], ['Ichiro Midori']]),
        participants: ['aoyama hanako', 'MIDORI ICHIRO'],
        active: ['aoyama hanako'],
      },
    ],
    [
      'the internal name is configured in kanji and shown romanized',
      {
        internal: ['青山 花子'],
        participants: ['Hanako Aoyama'],
        caption: 'Hanako Aoyama',
      },
    ],
    [
      'no one matches an internal name although one external guest is expected',
      {
        internal: ['青山 花子'],
        guests: invitedGuests(1, [['青山 花子']]),
        participants: ['Hanako Aoyama'],
        caption: 'Hanako Aoyama',
      },
    ],
    [
      'no one matches an internal name and several people are present',
      {
        internal: ['青山 花子'],
        guests: invitedGuests(5, [['青山 花子']]),
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'no one matches an internal name and the answerer is unknown',
      { participants: ['Jiro Sakurai', 'Saburo Kaede'] },
    ],
    [
      'the answerer is unknown although the guest counts allow one',
      {
        guests: invitedGuests(1),
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
      },
    ],
    [
      'no external guest was invited',
      {
        guests: invitedGuests(0),
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'more people match no internal name than external guests were invited',
      {
        guests: invitedGuests(1),
        participants: ['Hanako Aoyama', 'Jiro Sakurai', 'Saburo Kaede'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'some internal guest has no name',
      {
        guests: invitedGuests(1, [['Hanako Aoyama'], []]),
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'externalGuestCount is absent',
      {
        guests: { internalGuestNames: [['Hanako Aoyama']] },
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'internalGuestNames is absent',
      {
        guests: { externalGuestCount: 1 },
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'both guest fields are absent',
      {
        guests: {},
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'the answerer matches both an external and an internal name',
      { external: ['Aoyama Hanako'], caption: 'Hanako Aoyama' },
    ],
    [
      'the answerer matches both an external name and the bot name',
      {
        bot: 'Meeting Helper',
        external: ['Helper Meeting'],
        caption: 'Helper Meeting',
      },
    ],
    [
      'the answerer is the bot under another word order',
      {
        bot: 'Meeting Helper',
        guests: invitedGuests(1),
        participants: ['Hanako Aoyama', 'helper meeting'],
        active: ['helper meeting'],
      },
    ],
    [
      'the active speaker is internal while the caption shows the external guest',
      {
        external: ['Jiro Sakurai'],
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        active: ['Hanako Aoyama'],
        caption: 'Jiro Sakurai',
      },
    ],
  ])('does not record when %s', async (_situation, meeting) => {
    expectNoRecording(await answerYes(meeting));
  });

  it.each<[string, Meeting]>([
    [
      'the only outsider answers and one external guest is expected',
      {
        guests: invitedGuests(1),
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'there are as many outsiders as invited external guests',
      {
        guests: invitedGuests(2),
        participants: ['Hanako Aoyama', 'Jiro Sakurai', 'Saburo Kaede'],
        active: ['Saburo Kaede'],
        caption: 'Saburo Kaede',
      },
    ],
    [
      'there are fewer outsiders than invited external guests',
      {
        guests: invitedGuests(3),
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        active: ['Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'the internal person present is shown in another word order',
      {
        internal: ['青山 花子'],
        guests: invitedGuests(1, [['青山 花子']]),
        participants: ['花子\u3000青山', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'the caption names an outsider who is spelled unlike every participant',
      {
        guests: invitedGuests(1),
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'J. Sakurai',
      },
    ],
  ])('records when %s', async (_situation, meeting) => {
    await expect(answerYes(meeting)).resolves.toEqual(recordedAsExternal);
  });

  const incompleteGuestFields: [string, GuestFields][] = [
    ['neither guest field', {}],
    ['only externalGuestCount', { externalGuestCount: 1 }],
    [
      'only internalGuestNames with a guest',
      { internalGuestNames: [['Hanako Aoyama']] },
    ],
    ['only an empty internalGuestNames', { internalGuestNames: [] }],
  ];

  it.each(incompleteGuestFields)(
    'judges no answer external when the config supplies %s',
    async (_supplied, guests) => {
      for (const meeting of [
        { caption: 'Jiro Sakurai' },
        { participants: ['Jiro Sakurai'], caption: 'Jiro Sakurai' },
        {
          participants: ['Hanako Aoyama', 'Jiro Sakurai'],
          active: ['Jiro Sakurai'],
        },
      ]) {
        expectNoRecording(
          await answerYes({
            ...meeting,
            guests,
            external: ['Jiro Sakurai'],
          }),
        );
      }
    },
  );

  it.each(incompleteGuestFields)(
    'still judges an internal name internal when the config supplies %s',
    async (_supplied, guests) => {
      const result = await answerYes({
        guests,
        caption: 'Hanako Aoyama',
      });

      expectNoRecording(result);
      expect(result.judgements).toContain('internal');
    },
  );

  const longNameWords = Array.from(
    { length: 30 },
    (_, index) => `Word${String(index + 10)}`,
  );
  const longName = longNameWords.join(' ');
  const reorderedLongName = [...longNameWords].reverse().join(' ');

  const outsiderAnswers = (
    internalGuestNames: string[][],
    participants: string[],
    answerer = 'Jiro Sakurai',
  ): Meeting => ({
    internal: ['Saburo Kaede'],
    guests: invitedGuests(1, internalGuestNames),
    participants,
    caption: answerer,
  });

  it.each<[string, Meeting, Meeting]>([
    [
      'an internal guest is shown under an unknown name before the external guest joins',
      outsiderAnswers(
        [['Hanako Aoyama']],
        ['Saburo Kaede', 'Hana (Sales)'],
        'Hana (Sales)',
      ),
      outsiderAnswers(
        [['Hanako Aoyama', 'Hana (Sales)']],
        ['Saburo Kaede', 'Hana (Sales)', 'Jiro Sakurai'],
      ),
    ],
    [
      'one invited internal guest is absent',
      outsiderAnswers(
        [['Hanako Aoyama'], ['Ichiro Midori']],
        ['Hanako Aoyama', 'Jiro Sakurai'],
      ),
      outsiderAnswers(
        [['Hanako Aoyama'], ['Ichiro Midori']],
        ['Hanako Aoyama', 'Ichiro Midori', 'Jiro Sakurai'],
      ),
    ],
    [
      'two guests can only match the same single present person',
      outsiderAnswers(
        [['Hanako Aoyama'], ['Hanako Aoyama', 'H Aoyama']],
        ['Hanako Aoyama', 'Jiro Sakurai'],
      ),
      outsiderAnswers(
        [['Hanako Aoyama'], ['Hanako Aoyama', 'H Aoyama']],
        ['Hanako Aoyama', 'H Aoyama', 'Jiro Sakurai'],
      ),
    ],
    [
      'an invited guest has an empty name list',
      outsiderAnswers(
        [['Hanako Aoyama'], []],
        ['Hanako Aoyama', 'Jiro Sakurai'],
      ),
      outsiderAnswers([['Hanako Aoyama']], ['Hanako Aoyama', 'Jiro Sakurai']),
    ],
    [
      'no internal guest was invited',
      outsiderAnswers([], ['Saburo Kaede', 'Jiro Sakurai']),
      outsiderAnswers(
        [['Hanako Aoyama']],
        ['Saburo Kaede', 'Hanako Aoyama', 'Jiro Sakurai'],
      ),
    ],
  ])(
    'judges by the invited internal guests present: not when %s',
    async (_situation, notExternal, external) => {
      expectNoRecording(await answerYes(notExternal));
      await expect(answerYes(external)).resolves.toEqual(recordedAsExternal);
    },
  );

  it.each<[string, string[][], string[]]>([
    [
      'all invited guests are present with one outsider',
      [['Hanako Aoyama'], ['Ichiro Midori']],
      ['Hanako Aoyama', 'Ichiro Midori', 'Jiro Sakurai'],
    ],
    [
      'a guest is shown under another of the listed names',
      [['青山 花子', 'Hanako Aoyama', 'haoyama']],
      ['aoyama hanako', 'Jiro Sakurai'],
    ],
    [
      'the bot and the configured internal person are present as well',
      [['Hanako Aoyama']],
      ['Facilitator', 'Saburo Kaede', 'Hanako Aoyama', 'Jiro Sakurai'],
    ],
    [
      'a guest has a 30-word name shown in another order',
      [[longName]],
      [reorderedLongName, 'Jiro Sakurai'],
    ],
  ])(
    'records an outsider when %s',
    async (_situation, guests, participants) => {
      await expect(
        answerYes(outsiderAnswers(guests, participants)),
      ).resolves.toEqual(recordedAsExternal);
    },
  );

  const firstGuest = ['Hanako Aoyama', 'H Aoyama'];
  const secondGuest = ['Hanako Aoyama'];

  it.each<[string, string[][], string[]]>([
    [
      'the flexible guest is listed first',
      [firstGuest, secondGuest],
      ['Hanako Aoyama', 'H Aoyama'],
    ],
    [
      'the flexible guest is listed last',
      [secondGuest, firstGuest],
      ['Hanako Aoyama', 'H Aoyama'],
    ],
    [
      'the flexible guest is listed first and people joined in reverse order',
      [firstGuest, secondGuest],
      ['H Aoyama', 'Hanako Aoyama'],
    ],
    [
      'the flexible guest is listed last and people joined in reverse order',
      [secondGuest, firstGuest],
      ['H Aoyama', 'Hanako Aoyama'],
    ],
    [
      'two earlier guests both have to move to another person',
      [
        ['Hanako Aoyama', 'Ichiro Midori'],
        ['Ichiro Midori', 'Shiro Tsubaki'],
        ['Hanako Aoyama'],
      ],
      ['Hanako Aoyama', 'Ichiro Midori', 'Shiro Tsubaki'],
    ],
  ])(
    'assigns each guest a different present person when %s',
    async (_situation, guests, present) => {
      await expect(
        answerYes(outsiderAnswers(guests, [...present, 'Jiro Sakurai'])),
      ).resolves.toEqual(recordedAsExternal);
    },
  );

  it('judges a name found only in internalGuestNames internal', async () => {
    const result = await answerYes({
      internal: ['Saburo Kaede'],
      guests: invitedGuests(1, [['青山 花子', 'Hanako Aoyama']]),
      participants: ['aoyama hanako', 'Jiro Sakurai'],
      caption: 'aoyama hanako',
    });

    expectNoRecording(result);
    expect(result.judgements).toContain('internal');
  });

  it('does not judge a configured external name external when it is also a guest name', async () => {
    const meeting = {
      external: ['Jiro Sakurai'],
      caption: 'Jiro Sakurai',
    };

    expectNoRecording(
      await answerYes({
        ...meeting,
        guests: invitedGuests(1, [['Sakurai Jiro']]),
      }),
    );
    await expect(
      answerYes({ ...meeting, guests: invitedGuests(1) }),
    ).resolves.toEqual(recordedAsExternal);
  });

  const guestsAndOneActiveOutsider: Meeting = {
    internal: ['Saburo Kaede'],
    guests: invitedGuests(1),
    participants: ['Hanako Aoyama', 'Jiro Sakurai'],
    active: ['Jiro Sakurai'],
  };

  it.each<[string, Meeting]>([
    ['no caption carries the answer', guestsAndOneActiveOutsider],
    [
      'the only caption naming the outsider carries other words',
      {
        ...guestsAndOneActiveOutsider,
        caption: 'Jiro Sakurai',
        captionText: 'よろしくお願いします',
      },
    ],
    [
      'the caption carrying the answer names an internal guest',
      { ...guestsAndOneActiveOutsider, caption: 'Hanako Aoyama' },
    ],
    [
      'no caption carries the answer and two outsiders are allowed',
      {
        ...guestsAndOneActiveOutsider,
        guests: invitedGuests(2),
        participants: ['Hanako Aoyama', 'Jiro Sakurai', 'Shiro Tsubaki'],
      },
    ],
  ])(
    'does not judge the active outsider by the participant count when %s',
    async (_situation, meeting) => {
      expectNoRecording(await answerYes(meeting));
      await expect(
        answerYes({
          ...meeting,
          caption: 'Jiro Sakurai',
          captionText: 'はい',
        }),
      ).resolves.toEqual(recordedAsExternal);
    },
  );

  const sharedShortTokens = Array.from({ length: 27 }, (_, index) =>
    'a'.repeat(6 * ((index % 6) + 1)),
  );
  const markerPositions = Array.from({ length: 6 }, (_, first) =>
    Array.from({ length: 6 - first }, (_, second) =>
      Array.from({ length: 6 - first - second }, (_, third) => [
        first,
        first + second,
        first + second + third,
      ]),
    ).flat(),
  ).flat();
  const lettersSharingNames = markerPositions.map((positions, nameIndex) => {
    const markers = positions.map(
      (position) => `${'a'.repeat(position)}b${'a'.repeat(6 - position)}`,
    );
    const offset = nameIndex % sharedShortTokens.length;
    const tokens = [
      ...sharedShortTokens.slice(offset),
      ...sharedShortTokens.slice(0, offset),
    ];
    return [
      ...tokens.slice(0, 2),
      markers[0],
      ...tokens.slice(2, 3),
      markers[1],
      ...tokens.slice(3, 4),
      markers[2],
      ...tokens.slice(4),
    ].join(' ');
  });

  it('judges a meeting of 30 long names sharing the same letters in the usual time', async () => {
    const present = lettersSharingNames.slice(0, 30);
    const unshownNames = lettersSharingNames.slice(30);
    const guests = present
      .slice(0, 20)
      .map((shown, index) => [unshownNames[index], shown]);
    const outsider = present[29];
    const startedAtMs = performance.now();

    const result = await answerYes({
      internal: ['Saburo Kaede'],
      guests: invitedGuests(10, guests),
      participants: present,
      active: [outsider],
      caption: outsider,
    });

    expect(performance.now() - startedAtMs).toBeLessThan(2000);
    expect(result).toEqual(recordedAsExternal);
  });

  it.each([
    ['in another order', reorderedLongName],
    ['in another order without spaces', reorderedLongName.replaceAll(' ', '')],
    [
      'in another order in full-width capitals',
      reorderedLongName
        .toUpperCase()
        .replace(/[!-~]/g, (character) =>
          String.fromCharCode(character.charCodeAt(0) + 0xfee0),
        ),
    ],
  ])('matches a 30-word display name shown %s', async (_variant, shown) => {
    await expect(
      answerYes({
        external: [longName],
        participants: ['Hanako Aoyama', shown],
        active: [shown],
      }),
    ).resolves.toEqual(recordedAsExternal);

    const internal = await answerYes({
      internal: [longName],
      guests: invitedGuests(1, [[longName]]),
      participants: [shown, 'Jiro Sakurai'],
      active: [shown],
    });
    expectNoRecording(internal);
    expect(internal.judgements).toContain('internal');
  });

  it('does not match a 30-word display name that differs by one word', async () => {
    const other = [...longNameWords.slice(1), 'Word99'].join(' ');

    expectNoRecording(
      await answerYes({
        external: [longName],
        participants: ['Hanako Aoyama', other],
        active: [other],
      }),
    );
  });

  it.each<[string, Meeting]>([
    ['an external guest named in the config', { external: ['Jiro Sakurai'] }],
    [
      'an outsider within the guest count',
      { guests: invitedGuests(2), caption: 'Jiro Sakurai' },
    ],
  ])(
    'records %s while a participant has a 30-word display name',
    async (_who, meeting) => {
      await expect(
        answerYes({
          ...meeting,
          participants: ['Hanako Aoyama', longName, 'Jiro Sakurai'],
          active: ['Jiro Sakurai'],
        }),
      ).resolves.toEqual(recordedAsExternal);
    },
  );

  it('accepts a refusal and a stop request from a participant with a 30-word display name', async () => {
    const refusal = 'いいえ、録画も文字起こしも結構です';
    const facilitator = {
      ...internalFacilitator,
      greetingText: '',
      internalSpeakerNames: ['Hanako Aoyama'],
      externalSpeakerNames: ['Jiro Sakurai'],
    };
    const participantDirectory = {
      listOtherParticipantNames: async () => ['Jiro Sakurai', longName],
      listActiveSpeakerNames: async () => [],
    };
    const refusing = new FakeSession();
    refusing.replies = [{ reply: 'refused', utterance: refusal, atMs: 1200 }];
    const recorder = { start: jest.fn(async () => undefined) };
    await expect(
      run(refusing, [], {
        facilitator,
        participantDirectory,
        captions: [{ speaker: longName, text: refusal }],
        recorder,
      }).requestRecordingConsent(),
    ).resolves.toBe('not-granted');
    expect(recorder.start).not.toHaveBeenCalled();

    const session = new FakeSession();
    const onStopRequested = jest.fn();
    const useCase = run(session, [], {
      facilitator,
      participantDirectory,
      captions: [{ speaker: 'Jiro Sakurai', text: 'はい' }],
      onStopRequested,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    useCase.noteCaption({
      timestamp: 't',
      speaker: longName,
      text: '録画を止めてください',
    });
    session.listener?.({
      utterance: '録画を止めてください',
      reply: 'unclear',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onStopRequested).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an internal person', 'Hanako Aoyama'],
    ['an external guest', 'Jiro Sakurai'],
    ['an unknown person', 'Saburo Kaede'],
  ])(
    'accepts a refusal of recording and transcription from %s',
    async (_who, speaker) => {
      const utterance = 'いいえ、録画も文字起こしも結構です';
      const session = new FakeSession();
      session.replies = [{ reply: 'refused', utterance, atMs: 1200 }];
      const recorder = { start: jest.fn(async () => undefined) };
      const useCase = run(session, [], {
        facilitator: {
          ...internalFacilitator,
          greetingText: '',
          internalSpeakerNames: ['Hanako Aoyama'],
          externalSpeakerNames: ['Jiro Sakurai'],
        },
        captions: [{ speaker, text: utterance }],
        recorder,
      });

      await expect(useCase.requestRecordingConsent()).resolves.toBe(
        'not-granted',
      );
      expect(recorder.start).not.toHaveBeenCalled();
      expect(session.spoken).toEqual([
        RECORDING_CONSENT_QUESTION,
        '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
      ]);
    },
  );

  it.each([
    ['an internal person', 'Hanako Aoyama'],
    ['an external guest', 'Jiro Sakurai'],
    ['an unknown person', 'Saburo Kaede'],
  ])('accepts a stop request from %s', async (_who, speaker) => {
    const session = new FakeSession();
    const onStopRequested = jest.fn();
    const useCase = run(session, [], {
      facilitator: {
        ...internalFacilitator,
        greetingText: '',
        internalSpeakerNames: ['Hanako Aoyama'],
        externalSpeakerNames: ['Jiro Sakurai'],
      },
      captions: [{ speaker: 'Jiro Sakurai', text: 'はい' }],
      onStopRequested,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');

    useCase.noteCaption({
      timestamp: 't',
      speaker,
      text: '録画を止めてください',
    });
    session.listener?.({
      utterance: '録画を止めてください',
      reply: 'unclear',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(onStopRequested).toHaveBeenCalledTimes(1);
  });
});
